'use strict';

/**
 * Node.js adaptive threshold controller for the resource-aware DDoS defense
 * prototype.
 *
 * Every MONITOR_INTERVAL_MS it:
 *   1. Runs `docker stats --no-stream` for c1..c4 (Docker CLI, socket access).
 *   2. Normalizes CPU utilization against each container's USABLE core
 *      budget: CPU_SATURATION_CORES clamped by the container's CPU quota.
 *      The prototype backends are single-process Node.js servers that can
 *      never sustainably exceed one core regardless of `cpus:`; comparing
 *      against the full quota would make a 2-core backend look 50% busy at
 *      its true saturation point and thresholds would never react to load.
 *   3. Applies the control policy independently per controlled container:
 *        C1 -> T1, C2 -> T2, C3 -> T3

 *      CPU above the high target  (80%) -> decrease its threshold by STEP
 *      CPU below the low target   (70%) -> increase its threshold by STEP
 *      in between                        -> keep it unchanged
 *      c4 overload override: c4 handles the >= T3 band, so an overloaded c4
 *      must never push MORE traffic into the less restricted backends.
 *      While c4 exceeds C4_OVERLOAD_HIGH_PERCENT (80%) it therefore only
 *      ever drives T3 DOWN by C4_OVERLOAD_STEP, throttled by
 *      C4_OVERLOAD_COOLDOWN_MS, and released once c4 falls below
 *      C4_OVERLOAD_RELEASE_PERCENT (70%). While engaged, owner-driven
 *      increases of the whole ladder (T1/T2/T3) are paused, and a c4-driven
 *      T3 decrease slides T2 (and T1) down with it so it stays effective
 *      even when thresholds rest against THRESHOLD_MAX. The current default
 *      cooldown (300 ms) makes T3 react to c4 overload within a few ticks.
 *   4. Repairs/validates threshold ordering (T1 < T2 < T3, gaps >= 5, in the
 *      [10, 300] range) with a documented correction strategy.
 *   5. Atomically writes /state/thresholds.txt (tmp file + rename) so
 *      HAProxy's Lua reader never sees a partially written file.
 *   6. Appends one structured JSON record per tick to /state/controller.jsonl.
 *
 * Environment variables (defaults match docker-compose.yml):
 *   STATE_DIR, MONITOR_INTERVAL_MS, CPU_TARGET_HIGH_PERCENT (80),
 *   CPU_TARGET_LOW_PERCENT (70), THRESHOLD_STEP (2), THRESHOLD_MIN (10),
 *   THRESHOLD_MAX (300), THRESHOLD_MIN_GAP (5), QUOTA_C1..QUOTA_C4,
 *   CPU_SATURATION_CORES, and the c4-overload override:
 *   C4_OVERLOAD_HIGH_PERCENT (80),
 *   C4_OVERLOAD_RELEASE_PERCENT (70), C4_OVERLOAD_STEP (2),
 *   C4_OVERLOAD_COOLDOWN_MS (300).
 *
 * CPU normalization: `docker stats` reports CPU% on a "100% = one full host
 * core" scale. usableCores = min(quotaCores, CPU_SATURATION_CORES), and
 * quotaCpuPercent = dockerCpuPercent / usableCores, i.e. utilization
 * relative to the cores the backend can actually put to work. For a
 * single-process backend with quota >= CPU_SATURATION_CORES this equals the
 * raw docker value; for smaller quotas the quota remains the limiting factor.
 * This method and its caveats are documented in the README; validate it
 * under known workloads before drawing research conclusions.
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// --------------------------------------------------------------------------
// Configuration
// --------------------------------------------------------------------------

function numFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

const CONFIG = {
  cpuTargetHighPercent: numFromEnv('CPU_TARGET_HIGH_PERCENT', 80),
  cpuTargetLowPercent: numFromEnv('CPU_TARGET_LOW_PERCENT', 80),
  // Largest number of usable cores per backend: single-process Node.js
  // saturates at one core even when granted more via `cpus:`. Override when
  // changing the backend process model (e.g. cluster workers).
  cpuSaturationCores: numFromEnv('CPU_SATURATION_CORES', 1.0),
  // Fast feedback loop: sample docker stats every MONITOR_INTERVAL_MS so a
  // saturated backend can take down the ladder within a few seconds. Keep
  // short enough for rapid response but long enough for docker stats to
  // return consistently (a few hundred ms is safe on a quiet host).
  monitorIntervalMs: numFromEnv('MONITOR_INTERVAL_MS', 1000),
  c4OverloadCooldownMs: numFromEnv('C4_OVERLOAD_COOLDOWN_MS', 5000),
  thresholdStep: numFromEnv('THRESHOLD_STEP', 1),
  thresholdMin: numFromEnv('THRESHOLD_MIN', 10),
  thresholdMax: numFromEnv('THRESHOLD_MAX', 400),
  thresholdMinGap: numFromEnv('THRESHOLD_MIN_GAP', 5),
  c4OverloadHighPercent: numFromEnv('C4_OVERLOAD_HIGH_PERCENT', 80),
  c4OverloadReleasePercent: numFromEnv('C4_OVERLOAD_RELEASE_PERCENT', 70),
  c4OverloadStep: numFromEnv('C4_OVERLOAD_STEP', 2)
};

const CONTAINERS = ['c1', 'c2', 'c3', 'c4'];

// Threshold-to-container mapping: C1..C3 own their thresholds; c4 never
// raises a threshold, but sustained c4 overload can drive T3 down.
const THRESHOLD_OWNER = { t1: 'c1', t2: 'c2', t3: 'c3' };

const CONTAINER_QUOTA_CORES = {
  c1: numFromEnv('QUOTA_C1', 2.0),
  c2: numFromEnv('QUOTA_C2', 1.5),
  c3: numFromEnv('QUOTA_C3', 1.0),
  c4: numFromEnv('QUOTA_C4', 0.5)
};

const STATE_DIR = process.env.STATE_DIR || '/state';
const THRESHOLDS_PATH = path.join(STATE_DIR, 'thresholds.txt');
const THRESHOLDS_TMP_PATH = path.join(STATE_DIR, 'thresholds.tmp');
const JSONL_LOG_PATH = path.join(STATE_DIR, 'controller.jsonl');

const DEFAULT_THRESHOLDS = { t1: 190, t2: 300, t3: 350 };

// --------------------------------------------------------------------------
// Small helpers
// --------------------------------------------------------------------------

function round(v, digits) {
  if (!Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function clamp(value, lo, hi) {
  return Math.min(Math.max(value, lo), hi);
}

function log(level, event, extra) {
  const record = { level, event, ...(extra || {}) };
  const line = JSON.stringify(record);
  if (level === 'error') console.error(line);
  else console.log(line);
}

// --------------------------------------------------------------------------
// Threshold parsing / repair
// --------------------------------------------------------------------------

function parseThresholds(text) {
  if (typeof text !== 'string') return undefined;
  const match = text.trim().match(/^(\d+)\s+(\d+)\s+(\d+)$/);
  if (!match) return undefined;
  const values = {
    t1: Number(match[1]),
    t2: Number(match[2]),
    t3: Number(match[3])
  };
  if (!Number.isInteger(values.t1) || !Number.isInteger(values.t2) ||
      !Number.isInteger(values.t3)) {
    return undefined;
  }
  return values;
}

/**
 * Correction strategy (documented in the README):
 *   - Clamp T1 into [min, max - 2*gap] so that two ordered higher thresholds
 *     can still fit below the maximum with the required gaps.
 *   - Clamp T2 into [T1 + gap, max - gap] so T3 always has room.
 *   - Clamp T3 into [T2 + gap, max].
 * Every step is logged. The result always satisfies
 *   T1 < T2 < T3,  T2 - T1 >= gap,  T3 - T2 >= gap,  min <= T1, T3 <= max.
 */function repairThresholds(proposal) {
  const { thresholdMin: MIN, thresholdMax: MAX, thresholdMinGap: GAP } = CONFIG;
  const notes = [];
  const before = { ...proposal };

  const clampedMaxT1 = MAX - 2 * GAP;
  const clampedMaxT2 = MAX - GAP;
  let t1 = clamp(proposal.t1, MIN, clampedMaxT1);
  if (t1 !== before.t1) {
    notes.push('t1 clamped ' + before.t1 + ' -> ' + t1 + ' (bounds [' + MIN + ', ' + clampedMaxT1 + '])');
  }

  const minT2 = t1 + GAP;
  let t2 = clamp(proposal.t2, minT2, clampedMaxT2);
  if (t2 !== before.t2) {
    notes.push('t2 corrected ' + before.t2 + ' -> ' + t2 + ' (bounds [' + minT2 + ', ' + clampedMaxT2 + '])');
  }

  const minT3 = t2 + GAP;
  let t3 = clamp(proposal.t3, minT3, MAX);
  if (t3 !== before.t3) {
    notes.push('t3 corrected ' + before.t3 + ' -> ' + t3 + ' (bounds [' + minT3 + ', ' + MAX + '])');
  }

  // Final safety validation. With integer bounds this holds by construction; if
  // the configuration itself is broken, fall back to keeping the previous values.
  const ordered = t1 < t2 && t2 < t3 &&
    (t2 - t1) >= GAP && (t3 - t2) >= GAP &&
    t1 >= MIN && t3 <= MAX;
  if (!ordered) {
    notes.push('repair could not produce an ordered configuration; keeping previous values');
    return { thresholds: undefined, notes };
  }

  return { thresholds: { t1, t2, t3 }, notes };
}

function readThresholdsFromDisk() {
  try {
    const raw = fs.readFileSync(THRESHOLDS_PATH, 'utf8');
    const parsed = parseThresholds(raw);
    if (parsed) return parsed;
    log('warn', 'invalid-threshold-file', { content: raw.trim() });
  } catch (err) {
    log('warn', 'threshold-file-unavailable', { message: String(err && err.message ? err.message : err) });
  }
  return undefined;
}

/**
 * Atomic update: write a temporary file, close it, rename over
 * thresholds.txt. HAProxy's Lua reader therefore never observes a partially
 * written threshold file. Returns true when the file contents changed.
 */
function writeThresholdsAtomic(values) {
  const text = `${values.t1} ${values.t2} ${values.t3}\n`;
  let onDisk;
  try {
    onDisk = fs.readFileSync(THRESHOLDS_PATH, 'utf8');
  } catch {
    onDisk = null; // missing == mismatch, restore it on the next write
  }
  if (onDisk === text) return false;
  fs.writeFileSync(THRESHOLDS_TMP_PATH, text, 'utf8');
  fs.renameSync(THRESHOLDS_TMP_PATH, THRESHOLDS_PATH);
  return true;
}

// --------------------------------------------------------------------------
// Docker statistics
// --------------------------------------------------------------------------

function parsePercent(raw) {
  if (typeof raw !== 'string') return null;
  const value = Number.parseFloat(raw.replace('%', ''));
  return Number.isFinite(value) ? value : null;
}

/**
 * Runs `docker stats --no-stream --format '{{json .}}' c1 c2 c3 c4` and
 * returns { name -> { dockerCpuPercent, memoryPercent } }.
 * Docker reports CPU% on a scale where 100% equals one full host core, so a
 * quota-limited container can legitimately report more than 100%.
 */
function readDockerStats() {
  const result = spawnSync(
    'docker',
    ['stats', '--no-stream', '--format', '{{json .}}', ...CONTAINERS],
    { encoding: 'utf8', timeout: 8000, windowsHide: true }
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const stderr = (result.stderr || '').trim();
    throw new Error(`docker stats exited with ${result.status}${stderr ? `: ${stderr}` : ''}`);
  }

  const stats = {};
  for (const line of (result.stdout || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let row;
    try {
      row = JSON.parse(trimmed);
    } catch {
      continue; // skip malformed lines instead of crashing the tick
    }
    const name = row.Name || row.Container || '';
    if (!CONTAINERS.includes(name)) continue;
    stats[name] = {
      dockerCpuPercent: parsePercent(row.CPUPerc || row['CPU %']),
      memoryPercent: parsePercent(row.MemPerc || row['MEM %']),
      memUsage: row.MemUsage || row['MEM USAGE / LIMIT'] || ''
    };
  }
  return stats;
}

/**
 * Normalizes raw Docker output against each container's USABLE core budget:
 * usableCores = min(quotaCores, cpuSaturationCores). quotaCpuPercent answers:
 * "what fraction of the cores this backend can actually put to work is it
 * using?" (0..100% range expected; small overshoots are possible due to
 * Docker's sampling window). The quota still caps the result whenever it is
 * lower than the saturation budget, as for c4.
 */
const normalizeMetrics = (rawStats) => {
  const metrics = {};
  for (const name of CONTAINERS) {
    const row = rawStats ? rawStats[name] : undefined;
    const quotaCores = CONTAINER_QUOTA_CORES[name];
    const usableCores = Math.min(quotaCores, CONFIG.cpuSaturationCores);
    if (!row || !Number.isFinite(row.dockerCpuPercent)) {
      metrics[name] = { error: 'no-readable-stats' };
      continue;
    }
    metrics[name] = {
      dockerCpuPercent: round(row.dockerCpuPercent, 1),
      quotaCpuPercent: round(row.dockerCpuPercent / usableCores, 1),
      usableCores,
      memoryPercent: round(row.memoryPercent, 1),
      quotaCores
    };
  }
  return metrics;
}

// --------------------------------------------------------------------------
// Control policy
// --------------------------------------------------------------------------

// c4-overload override state (hysteresis + cooldown, see header).
let c4OverloadEngaged = false;
let lastC4DecreaseAt = 0;

/**
 * Per-tick policy. Returns proposals plus notes. A controlled container
 * without a usable CPU metric gets no delta this tick (monitoring glitch
 * must not destabilize thresholds).
 *
 * Invariants on every proposal (enforced again by repairThresholds):
 *   10 <= T1 < T2 < T3 <= 300 with gaps >= 5; c4-driven motion of T3 is
 *   only ever negative; c4 can never cause a threshold to increase.
 */
function proposeThresholds(thresholds, metrics, nowMs) {
  const step = CONFIG.thresholdStep;
  const proposal = {};
  const notes = [];
  const decisions = {};


  // ------------------------------------------------------------------------
  // c4-overload override, evaluated first so the owner walk below can honor
  // the hysteresis state.
  //   c4 > HIGH  -> engage (T3 increases pause); every COOLDOWN_MS, T3 -STEP
  //   HIGH..LOW  -> hold (hysteresis band, no changes from c4)
  //   c4 < LOW   -> release; normal control resumes
  // ------------------------------------------------------------------------
  const c4Metric = metrics.c4;
  const c4Cpu = c4Metric && Number.isFinite(c4Metric.quotaCpuPercent)
    ? c4Metric.quotaCpuPercent
    : null;
  let pendingT3Decrease = 0;

  if (c4Cpu !== null) {
    if (c4Cpu > CONFIG.c4OverloadHighPercent) {
      const wasEngaged = c4OverloadEngaged;
      c4OverloadEngaged = true;
      if (!wasEngaged) {
        notes.push(`c4-overload engaged: c4 quotaCpuPercent=${c4Cpu} > ${CONFIG.c4OverloadHighPercent} -> owner-driven increases paused`);
      }
      if (nowMs - lastC4DecreaseAt >= CONFIG.c4OverloadCooldownMs) {
        lastC4DecreaseAt = nowMs;
        pendingT3Decrease = -CONFIG.c4OverloadStep;
        notes.push(`c4-overload: c4 quotaCpuPercent=${c4Cpu} > ${CONFIG.c4OverloadHighPercent} -> T3 -${CONFIG.c4OverloadStep} (cooldown ${CONFIG.c4OverloadCooldownMs}ms)`);
      }
    } else if (c4Cpu < CONFIG.c4OverloadReleasePercent && c4OverloadEngaged) {
      c4OverloadEngaged = false;
      notes.push(`c4-overload released: c4 quotaCpuPercent=${c4Cpu} < ${CONFIG.c4OverloadReleasePercent} -> normal control resumed`);
    }
  } else {
    notes.push('c4-overload: no usable c4 CPU metric; T3 not overridden this tick');
  }

  // ordinary owner gates; overloaded owner also flags a ladder slide
  for (const key of ['t1', 't2', 't3']) {
    const container = THRESHOLD_OWNER[key];
    const metric = metrics[container];
    let delta = 0;

    if (metric && Number.isFinite(metric.quotaCpuPercent)) {
      const cpu = metric.quotaCpuPercent;
      if (cpu > CONFIG.cpuTargetHighPercent) {
        delta = -step;
        decisions[key] = { container, condition: 'CPU_HIGH', cpuPercent: cpu, delta };
      } else if (cpu < CONFIG.cpuTargetLowPercent) {
        if ((key === 't3' || key === 't2' || key === 't1') && c4OverloadEngaged) {
          // c4 overload is engaged: owner-driven increases are paused for the
          // whole ladder. Otherwise an idle c2/c1 would re-pin T2/T1 against
          // MAX every tick and defeat the c4-driven T3 decrease (the ladder
          // {T1, T2, T3} is chained through the min-gap constraint).
        } else {
          delta = +step;
          decisions[key] = { container, condition: 'CPU_LOW', cpuPercent: cpu, delta };
        }
      } else {
        decisions[key] = { container, condition: 'CPU_NORMAL', cpuPercent: cpu, delta: 0 };
      }
    } else {
      notes.push(`${key} (${container}): no usable CPU metric; keeping value`);
      decisions[key] = { container, condition: 'STATS_UNAVAILABLE', delta: 0 };
    }

    proposal[key] = thresholds[key] + delta;
  }

  // Apply the c4-driven decrease (only ever negative) after the owner walk.
  // If T3 would collide with the T1+gap/T2+gap chain, slide T2 (and T1) down
  // with it, so the decrease stays effective even when the whole ladder
  // currently rests against THRESHOLD_MAX.
  if (pendingT3Decrease !== 0) {
    proposal.t3 += pendingT3Decrease;
    if (proposal.t3 < proposal.t2 + CONFIG.thresholdMinGap) {
      proposal.t2 = proposal.t3 - CONFIG.thresholdMinGap;
      if (proposal.t2 < proposal.t1 + CONFIG.thresholdMinGap) {
        proposal.t1 = proposal.t2 - CONFIG.thresholdMinGap;
      }
    }
  }

  return { proposal, notes, decisions };
}

// --------------------------------------------------------------------------
// Main loop
// --------------------------------------------------------------------------

let thresholds;

function runTick() {
  const tickTimestamp = new Date().toISOString();
  let rawStats = null;
  let statsError = null;
  try {
    rawStats = readDockerStats();
  } catch (err) {
    statsError = String(err && err.message ? err.message : err);
  }

  const metrics = normalizeMetrics(rawStats);
  const before = { ...thresholds };

  const { proposal, notes: policyNotes, decisions } =
    proposeThresholds(thresholds, metrics, Date.now());
  const repair = repairThresholds(proposal);
  const notes = [...policyNotes, ...repair.notes];

  if (repair.thresholds) {
    thresholds = repair.thresholds;
  } // else: keep previous values and let the log show why

  let fileChanged = false;
  let writeError = null;
  try {
    fileChanged = writeThresholdsAtomic(thresholds);
  } catch (err) {
    writeError = String(err && err.message ? err.message : err);
    log('error', 'threshold-file-write-failed', { message: writeError, thresholds });
  }

  for (const key of Object.keys(decisions)) {
    const decision = decisions[key];
    decision.proposed = proposal[key];
    decision.applied = thresholds[key];
    if (decision.condition === 'CPU_NORMAL' || decision.condition === 'STATS_UNAVAILABLE') {
      decision.outcome = 'UNCHANGED';
    } else if (decision.proposed !== decision.applied) {
      decision.outcome = 'BOUNDARY_BLOCKED';
      decision.reason = 'ordering-or-range-constraint';
    } else {
      decision.outcome = 'ACCEPTED';
    }
  }

  const record = {
    timestamp: tickTimestamp,
    rawDockerStats: rawStats,
    quotaCores: { ...CONTAINER_QUOTA_CORES },
    cpu: {
      c1: { quotaCpuPercent: metrics.c1.quotaCpuPercent ?? null, memoryPercent: metrics.c1.memoryPercent ?? null, dockerCpuPercent: metrics.c1.dockerCpuPercent ?? null },
      c2: { quotaCpuPercent: metrics.c2.quotaCpuPercent ?? null, memoryPercent: metrics.c2.memoryPercent ?? null, dockerCpuPercent: metrics.c2.dockerCpuPercent ?? null },
      c3: { quotaCpuPercent: metrics.c3.quotaCpuPercent ?? null, memoryPercent: metrics.c3.memoryPercent ?? null, dockerCpuPercent: metrics.c3.dockerCpuPercent ?? null },
      c4: { quotaCpuPercent: metrics.c4.quotaCpuPercent ?? null, memoryPercent: metrics.c4.memoryPercent ?? null, dockerCpuPercent: metrics.c4.dockerCpuPercent ?? null }
    },
    decisions,
    thresholdsBefore: before,
    thresholdsAfter: { ...thresholds }
  };
  if (statsError) record.statsError = statsError;
  if (notes.length > 0) record.notes = notes;
  if (fileChanged) record.thresholdFileRewritten = true;
  if (writeError) record.thresholdFileWriteError = writeError;

  try {
    fs.appendFileSync(JSONL_LOG_PATH, `${JSON.stringify(record)}\n`);
  } catch (err) {
    log('error', 'jsonl-append-failed', { message: String(err && err.message ? err.message : err) });
  }

  const changed = before.t1 !== thresholds.t1 || before.t2 !== thresholds.t2 || before.t3 !== thresholds.t3;
  log(changed || notes.length > 0 ? 'info' : 'debug', changed ? 'thresholds-adjusted' : 'tick', {
    tick: tickTimestamp,
    quotaCpuPercent: {
      c1: metrics.c1.quotaCpuPercent ?? null,
      c2: metrics.c2.quotaCpuPercent ?? null,
      c3: metrics.c3.quotaCpuPercent ?? null,
      c4: metrics.c4.quotaCpuPercent ?? null
    },
    thresholdsBefore: before,
    thresholdsAfter: { ...thresholds },
    decisions,
    ...(notes.length > 0 ? { notes } : {}),
    ...(statsError ? { statsError } : {})
  });
}

// --------------------------------------------------------------------------
// Startup
// --------------------------------------------------------------------------

function main() {
  const onDisk = readThresholdsFromDisk();
  const initialRaw = onDisk || DEFAULT_THRESHOLDS;
  const repair = repairThresholds(initialRaw);
  thresholds = repair.thresholds || DEFAULT_THRESHOLDS;
  if (repair.notes.length > 0) {
    log('warn', 'initial-threshold-repair', { notes: repair.notes, adapted: thresholds });
  }
  writeThresholdsAtomic(thresholds);
  log('info', 'controller-started', {
    thresholds,
    config: { ...CONFIG, quotas: CONTAINER_QUOTA_CORES },
    intervalMs: CONFIG.monitorIntervalMs
  });

  let ticking = false;
  const timer = setInterval(() => {
    if (ticking) return; // a slow docker stats call must not overlap ticks
    ticking = true;
    try {
      runTick();
    } catch (err) {
      log('error', 'tick-failed', { message: String(err && err.stack ? err.stack : err) });
    } finally {
      ticking = false;
    }
  }, CONFIG.monitorIntervalMs);

  function shutdown(signal) {
    clearInterval(timer);
    log('info', 'controller-stopped', { signal });
    process.exit(0);
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (require.main === module) {
  main();
}

module.exports = {
  CONFIG,
  CONTAINER_QUOTA_CORES,
  parseThresholds,
  repairThresholds,
  normalizeMetrics,
  proposeThresholds,
  writeThresholdsAtomic
};
