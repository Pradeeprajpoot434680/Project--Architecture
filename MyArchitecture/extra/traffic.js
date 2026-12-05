'use strict';

/**
 * Continuous workload generator for the adaptive HAProxy lab.
 *
 * Usage (host):
 *   node tools/traffic.js [host] [port] [clientCount] [requestsPerClient]
 *                         [workers] [workMs] [requestIntervalBaseMs]
 *                         [requestIntervalStepMs] [source-ips]
 *
 * Recommended (inside the lab's Docker network, one distinct source IP per
 * client so HAProxy's `track-sc0 src` stick table sees distinct identities):
 *   docker compose run --rm loadgen
 *
 * Behaviour:
 *   - clientCount client labels (client-001 .. client-NNN) send
 *     requestsPerClient requests per round, continuously.
 *   - Pacing: client i waits roughly
 *       requestIntervalBaseMs - requestIntervalStepMs * i   (±10% jitter)
 *     between its own consecutive requests. Defaults 40 / 0.5 ms spread the
 *     per-IP request rates across the threshold bands (slower clients land
 *     in lower bands; clients whose 10 s rate pushes past T3 land in c4).
 *     Pass 0 0 for the old fire-when-free behaviour.
 *   - source-ips: when run inside the Docker network (CAP_NET_ADMIN), the
 *     generator first adds <own-subnet>.201 .. .201+count-1 as alias IPs to
 *     its interface and binds each client to one of them, so HAProxy's
 *     source-IP stick table sees CLIENT_COUNT distinct source IPs. The
 *     X-Lab-Client-Label header is kept as a logical identity in all modes.
 *   - workers caps the number of concurrently in-flight requests.
 *
 * Stop with Ctrl+C.
 */

const http = require('node:http');
const os = require('node:os');
const { execSync } = require('node:child_process');

const [
  , // node
  , // script
  hostArg,
  portArg,
  clientCountArg,
  requestsPerClientArg,
  workersArg,
  workMsArg,
  intervalBaseArg,
  intervalStepArg
] = process.argv;

const HOST = hostArg || '127.0.0.1';
const PORT = Number.parseInt(portArg || '8080', 10);
const CLIENT_COUNT = Math.max(30, Number.parseInt(clientCountArg || '30', 10));
const REQUESTS_PER_CLIENT = Math.max(
  1,
  Number.parseInt(requestsPerClientArg || '100', 10)
);
const WORKERS = Math.max(1, Number.parseInt(workersArg || '12', 10));
const WORK_MS = Math.max(0, Number.parseInt(workMsArg || '0', 10));
const INTERVAL_BASE_MS = Math.max(
  0,
  intervalBaseArg === undefined ? 40 : Number.parseFloat(intervalBaseArg)
);
const INTERVAL_STEP_MS = Math.max(
  0,
  intervalStepArg === undefined ? 0.5 : Number.parseFloat(intervalStepArg)
);
if (!Number.isFinite(INTERVAL_BASE_MS) || !Number.isFinite(INTERVAL_STEP_MS)) {
  console.error('requestIntervalBaseMs / requestIntervalStepMs must be numbers');
  process.exit(1);
}

const SOURCE_IPS_REQUESTED =
  process.argv.includes('source-ips') ||
  process.env.LAB_SOURCE_IPS === '1';

if (SOURCE_IPS_REQUESTED && (HOST === '127.0.0.1' || HOST === 'localhost')) {
  console.error(
    '[source-ips] host=' + HOST + ' reaches HAProxy through the published\n' +
    'port, so HAProxy would still see a single docker-proxy source IP.\n' +
    "Run 'docker compose run --rm loadgen' instead (host=haproxy on ddosnet)."
  );
  process.exit(1);
}

const REQUEST_TIMEOUT_MS = 8000;
const REPORT_INTERVAL_MS = 5000;
const SCHEDULER_TICK_MS = 5;
const ALIAS_BASE_OCTET = 201; // starts above Docker's sequential allocations

// --------------------------------------------------------------------------
// Distinct source IPs (alias addresses on this container's interface)
// --------------------------------------------------------------------------

function netmaskToPrefix(netmask) {
  let prefix = 0;
  for (const octet of String(netmask).split('.')) {
    const bits = (Number.parseInt(octet, 10) >>> 0).toString(2).match(/1/g);
    prefix += bits ? bits.length : 0;
  }
  return prefix;
}

function findPrimaryIface() {
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        return { name, address: addr.address, netmask: addr.netmask };
      }
    }
  }
  return null;
}

function prepareSourceIps() {
  const iface = findPrimaryIface();
  if (!iface) {
    console.error('[source-ips] no non-internal IPv4 interface found');
    process.exit(1);
  }
  const prefix = netmaskToPrefix(iface.netmask);
  if (prefix > 24) {
    console.error(
      `[source-ips] subnet prefix /${prefix} has no room for alias addresses`
    );
    process.exit(1);
  }
  if (ALIAS_BASE_OCTET + CLIENT_COUNT - 1 > 254) {
    console.error(
      `[source-ips] CLIENT_COUNT=${CLIENT_COUNT} too large to alias from ` +
      `.${ALIAS_BASE_OCTET}`
    );
    process.exit(1);
  }

  const octets = iface.address.split('.');
  const aliases = [];
  for (let i = 0; i < CLIENT_COUNT; i++) {
    aliases.push(
      `${octets[0]}.${octets[1]}.${octets[2]}.${ALIAS_BASE_OCTET + i}`
    );
  }
  const command = aliases
    .map(function mapAlias(ip) {
      // Existing aliases from a previous run are not an error.
      return `ip -4 addr add ${ip}/${prefix} dev ${iface.name} 2>/dev/null || true`;
    })
    .join(' && ');
  try {
    execSync(command, { stdio: 'inherit' });
  } catch (err) {
    console.error(`[source-ips] could not add alias addresses: ${err.message}`);
    process.exit(1);
  }
  return aliases;
}

const SOURCE_ALIASES = SOURCE_IPS_REQUESTED ? prepareSourceIps() : null;

// --------------------------------------------------------------------------
// Request plumbing
// --------------------------------------------------------------------------

const agent = new http.Agent({
  keepAlive: true,
  maxSockets: WORKERS,
  maxFreeSockets: WORKERS
});

const clients = Array.from(
  { length: CLIENT_COUNT },
  (_, index) => {
    return {
      label: `client-${String(index + 1).padStart(3, '0')}`,
      localAddress: SOURCE_ALIASES ? SOURCE_ALIASES[index] : undefined,
      // Legacy mode (base 0) fires whenever an in-flight slot is free; paced
      // mode spaces this client's own requests by its interval.
      intervalMs:
        INTERVAL_BASE_MS > 0
          ? Math.max(1, INTERVAL_BASE_MS - index * INTERVAL_STEP_MS)
          : 0,
      completed: 0,
      nextDueAt: 0
    };
  }
);

const stats = {
  rounds: 0,
  sent: 0,
  completed: 0,
  ok: 0,
  fail: 0,
  codes: {},
  containers: {},
  latencies: [],
  active: 0
};

let stopping = false;
let nextScheduleIndex = 0;

// A round is complete once every client label has finished another batch of
// REQUESTS_PER_CLIENT requests.
function completedRounds() {
  let minBatches = Number.POSITIVE_INFINITY;
  for (const client of clients) {
    minBatches = Math.min(
      minBatches,
      Math.floor(client.completed / REQUESTS_PER_CLIENT)
    );
  }
  return Number.isFinite(minBatches) ? minBatches : 0;
}

function launchOne(client) {
  const requestNumber = client.completed;
  const path = WORK_MS > 0 ? `/work?ms=${WORK_MS}` : '/';
  const started = Date.now();

  stats.sent++;
  stats.active++;

  let finished = false;

  function finish() {
    if (finished) return;
    finished = true;
    stats.active--;
    stats.completed++;

    const batches = Math.floor(client.completed / REQUESTS_PER_CLIENT);
    if (batches > stats.rounds) {
      stats.rounds = batches;
      console.log(
        `[round ${stats.rounds}] completed: ` +
        `${CLIENT_COUNT} client labels × ${REQUESTS_PER_CLIENT} requests`
      );
    }
    if (!stopping) {
      scheduleDueCheck();
    }
  }

  const req = http.request(
    {
      host: HOST,
      port: PORT,
      path,
      method: 'GET',
      agent,
      localAddress: client.localAddress,
      timeout: REQUEST_TIMEOUT_MS,
      headers: {
        'X-Lab-Client-Label': client.label,
        'X-Lab-Request-Number': String(requestNumber)
      }
    },
    (res) => {
      let body = '';

      res.on('data', (chunk) => {
        body += chunk;
      });

      res.on('end', () => {
        const code = res.statusCode;
        stats.codes[code] = (stats.codes[code] || 0) + 1;

        if (code === 200) {
          stats.ok++;
          stats.latencies.push(Date.now() - started);

          try {
            const json = JSON.parse(body);
            const container = json.container || 'unknown';
            stats.containers[container] =
              (stats.containers[container] || 0) + 1;
          } catch {
            // Keep the status and latency result even if the body is not JSON.
          }
        } else {
          stats.fail++;
        }

        client.completed++;
        finish();
      });
    }
  );

  req.on('timeout', () => {
    req.destroy(new Error('request timeout'));
  });

  req.on('error', () => {
    stats.fail++;
    stats.codes.err = (stats.codes.err || 0) + 1;
    finish();
  });

  req.end();
}

const scheduler = setInterval(scanDue, SCHEDULER_TICK_MS);

function scanDue() {
  if (stopping) return;
  const now = Date.now();

  let scanned = 0;
  while (scanned < CLIENT_COUNT) {
    if (stats.active >= WORKERS) return; // in-flight cap reached

    const client = clients[nextScheduleIndex % CLIENT_COUNT];
    nextScheduleIndex++;
    scanned++;

    if (client.intervalMs === 0 || client.nextDueAt <= now) {
      launchOne(client);
      client.nextDueAt =
        now + client.intervalMs * (0.9 + Math.random() * 0.2);
    }
  }
}

// When the in-flight cap is hit mid-scan, resume the scan after the next
// response frees a slot.
function scheduleDueCheck() {
  setImmediate(scanDue);
}

function percentile(sorted, q) {
  if (sorted.length === 0) return null;
  const index = Math.min(
    sorted.length - 1,
    Math.floor(q * sorted.length)
  );
  return sorted[index];
}

function report() {
  const sorted = [...stats.latencies].sort((a, b) => a - b);

  console.log(JSON.stringify({
    timestamp: new Date().toISOString(),
    continuous: true,
    roundsStarted: completedRounds() + 1,
    configuredClientLabels: CLIENT_COUNT,
    requestsPerClientPerRound: REQUESTS_PER_CLIENT,
    workers: WORKERS,
    workMs: WORK_MS,
    pacing: INTERVAL_BASE_MS > 0
      ? { baseMs: INTERVAL_BASE_MS, stepMs: INTERVAL_STEP_MS }
      : null,
    sourceIps: Boolean(SOURCE_ALIASES),
    sent: stats.sent,
    completed: stats.completed,
    inFlight: stats.active,
    ok: stats.ok,
    fail: stats.fail,
    statusCodes: stats.codes,
    backendDistribution: stats.containers,
    latencyMs: {
      p50: percentile(sorted, 0.50),
      p95: percentile(sorted, 0.95),
      max: sorted.length ? sorted[sorted.length - 1] : null
    }
  }));

  // Keep memory bounded during long runs.
  stats.latencies = stats.latencies.slice(-5000);
}

function shutdown() {
  if (stopping) return;
  stopping = true;

  console.log('\nStopping generator; waiting for outstanding requests...');

  clearInterval(scheduler);
  clearInterval(reportTimer);

  const waitUntilIdle = setInterval(() => {
    if (stats.active === 0) {
      clearInterval(waitUntilIdle);
      clearTimeout(forceExitTimer);
      agent.destroy();
      report();
      process.exit(0);
    }
  }, 100);

  const forceExitTimer = setTimeout(() => {
    clearInterval(waitUntilIdle);
    agent.destroy();
    report();
    process.exit(0);
  }, REQUEST_TIMEOUT_MS + 1000);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

console.log(
  `[loadgen] ${CLIENT_COUNT} clients × ${REQUESTS_PER_CLIENT} requests/round, ` +
  `maxInFlight=${WORKERS}, ` +
  (INTERVAL_BASE_MS > 0
    ? `pacing base=${INTERVAL_BASE_MS}ms step=${INTERVAL_STEP_MS}ms`
    : 'pacing disabled') +
  (SOURCE_ALIASES
    ? `, source IPs ${SOURCE_ALIASES[0]} .. ${SOURCE_ALIASES[CLIENT_COUNT - 1]}`
    : ", single source IP (use the 'source-ips' flag for distinct IPs)")
);

const reportTimer = setInterval(report, REPORT_INTERVAL_MS);

scanDue();
