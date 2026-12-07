#!/usr/bin/env node
/**
 * Controlled local comparison load runner.
 * Sends the same bounded request pattern to the selected locally running
 * architecture and writes a JSON report with status, latency, throughput,
 * and backend distribution. Run each architecture separately on the same
 * workload and compare the generated reports.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (!item.startsWith('--')) throw new Error(`Unexpected argument: ${item}`);
    const key = item.slice(2);
    if (key === 'help') { out.help = true; continue; }
    if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`Missing value for --${key}`);
    out[key] = argv[++i];
  }
  return out;
}

function positiveInt(value, fallback, name, max) {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`${name} must be an integer from 1 to ${max}`);
  return n;
}

const help = `Usage: node Scripts/compare.js --architecture NAME [options]

Required: --architecture AdaptiveDDoSDefence|MultiLevelDefence|RoundRobin
Options:  --url URL             (default http://127.0.0.1:8080)
          --count N             total requests (default 100, max 5000)
          --concurrency N       simultaneous requests (default 5, max 500)
          --per-ip N            requests sent before changing simulated IP (default 10)
          --work-ms N           /work CPU work parameter (default 100, max 1000)
          --timeout-ms N        per-request timeout (default 10000, max 120000)
          --label TEXT          optional experiment label

Example: node Scripts/compare.js --architecture MultiLevelDefence --count 500 --per-ip 5 --concurrency 10 --work-ms 100
`;

function percentile(sorted, p) {
  if (!sorted.length) return null;
  return Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(2));
}

async function main() {
  const opt = args(process.argv.slice(2));
  if (opt.help) { process.stdout.write(help); return; }
  const architectureAliases = {
    adaptive: 'AdaptiveDDoSDefence',
    'adaptive-ddos-defence': 'AdaptiveDDoSDefence',
    adaptiveddosdefence: 'AdaptiveDDoSDefence',
    multileveldefence: 'MultiLevelDefence',
    'multi-level-defence': 'MultiLevelDefence',
    'multilevel-defense': 'MultiLevelDefence',
    'multi-level': 'MultiLevelDefence',
    multilevel: 'MultiLevelDefence',
    'round-robin': 'RoundRobin',
    roundrobin: 'RoundRobin'
  };
  const architecture = architectureAliases[opt.architecture?.toLowerCase()];
  if (!architecture) {
    throw new Error('Set --architecture to adaptive, AdaptiveDDoSDefence, MultiLevelDefence, or round-robin.');
  }
  const base = new URL(opt.url || process.env.BASE_URL || 'http://127.0.0.1:8080');
  if (!['localhost', '127.0.0.1', '::1'].includes(base.hostname)) {
    throw new Error('Refusing non-local target. This comparison runner is restricted to localhost.');
  }
  const count = positiveInt(opt.count, 100, '--count', 5000);
  const concurrency = positiveInt(opt.concurrency, 5, '--concurrency', 500);
  const perIp = positiveInt(opt['per-ip'], 10, '--per-ip', 5000);
  const workMs = positiveInt(opt['work-ms'], 100, '--work-ms', 1000);
  const timeoutMs = positiveInt(opt['timeout-ms'], 10000, '--timeout-ms', 120000);
  const label = opt.label || `${architecture}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const latencies = [];
  const statuses = {};
  const backends = {};
  const failures = [];
  let completed = 0;
  let cursor = 0;
  const startedAt = new Date();
  const wallStart = performance.now();
  const ipFor = n => `198.51.${Math.floor(n / 254) % 254}.${(n % 254) + 1}`;

  console.log(`Architecture=${architecture} target=${base.origin} count=${count} concurrency=${concurrency} perIp=${perIp} workMs=${workMs}`);
  const workers = Array.from({ length: Math.min(concurrency, count) }, async () => {
    while (true) {
      const i = cursor++;
      if (i >= count) return;
      const ip = ipFor(Math.floor(i / perIp));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const t0 = performance.now();
      let status = 'NETWORK_ERROR';
      try {
        const response = await fetch(new URL(`/work?ms=${workMs}`, base), {
          headers: { 'x-forwarded-for': ip, 'x-request-id': crypto.randomUUID(), accept: 'application/json' },
          signal: controller.signal
        });
        status = String(response.status);
        const body = await response.text();
        const elapsed = performance.now() - t0;
        latencies.push(elapsed);
        statuses[status] = (statuses[status] || 0) + 1;
        let payload;
        try { payload = JSON.parse(body); } catch {}
        const backend = payload?.container || 'unknown';
        backends[backend] = (backends[backend] || 0) + 1;
        if (!response.ok) failures.push({ request: i + 1, ip, status, latencyMs: Number(elapsed.toFixed(2)) });
        completed++;
        console.log(`[${completed}/${count}] ip=${ip} status=${status} backend=${backend} latency=${elapsed.toFixed(2)}ms`);
      } catch (err) {
        const elapsed = performance.now() - t0;
        statuses[status] = (statuses[status] || 0) + 1;
        failures.push({ request: i + 1, ip, status, error: err.name === 'AbortError' ? 'timeout' : err.message, latencyMs: Number(elapsed.toFixed(2)) });
        completed++;
        console.log(`[${completed}/${count}] ip=${ip} status=${status} latency=${elapsed.toFixed(2)}ms error=${err.name === 'AbortError' ? 'timeout' : err.message}`);
      } finally { clearTimeout(timer); }
    }
  });
  await Promise.all(workers);
  const durationMs = performance.now() - wallStart;
  latencies.sort((a, b) => a - b);
  const successful = Object.entries(statuses).filter(([s]) => Number(s) >= 200 && Number(s) < 400).reduce((n, [, v]) => n + v, 0);
  const report = {
    label,
    architecture,
    target: base.origin,
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    workload: { totalRequests: count, concurrency, requestsPerSimulatedIp: perIp, simulatedIpCount: Math.ceil(count / perIp), workMs, timeoutMs },
    results: {
      sent: count,
      completed,
      successful,
      failed: count - successful,
      statusCodes: statuses,
      backendDistribution: backends,
      responseTimeMs: { average: latencies.length ? Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2)) : null, p50: percentile(latencies, .5), p95: percentile(latencies, .95), max: latencies.length ? Number(latencies.at(-1).toFixed(2)) : null },
      durationMs: Number(durationMs.toFixed(2)),
      throughputRequestsPerSecond: Number((completed / (durationMs / 1000)).toFixed(2))
    },
    failures
  };
  const resultFolder = architecture === 'AdaptiveDDoSDefence'
    ? 'AdaptiveDDoSDefenseResult'
      : architecture === 'MultiLevelDefence'
      ? 'MultiLevelDefenseResults'
      : 'RoundRobinResult';
  const resultsDir = path.join(__dirname, 'results', resultFolder);
  fs.mkdirSync(resultsDir, { recursive: true });
  const filename = `${label.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;
  fs.writeFileSync(path.join(resultsDir, filename), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\nReport: Scripts/results/${resultFolder}/${filename}`);
  console.log(JSON.stringify(report.results, null, 2));
}

main().catch(err => { console.error(`Error: ${err.message}\n\n${help}`); process.exitCode = 2; });
