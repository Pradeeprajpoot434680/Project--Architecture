#!/usr/bin/env node
/**
 * Bounded local genuine-user simulation. Each simulated user gets a unique
 * documentation-range IP and sends a random 1–5 requests with a random
 * 0–100 ms pause between requests, then disconnects.
 * Designed to run alongside compare.js against an owned localhost stack.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '');
    if (key === 'help') { out.help = true; continue; }
    if (!argv[i].startsWith('--') || !argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`Invalid option near ${argv[i]}`);
    out[key] = argv[++i];
  }
  return out;
}

function int(value, fallback, key, max) {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`${key} must be 1-${max}`);
  return n;
}

const help = `Usage: node Scripts/genuine-users.js [options]
  --architecture NAME  architecture currently under test (required)
  --users N          simulated users (default 30, max 500)
  --concurrency N    simultaneous users (default 10, max 50)
  --work-ms N        /work duration (default 10, max 1000)
  --url URL          local URL (default http://127.0.0.1:8080)
  --timeout-ms N     request timeout (default 10000, max 120000)

Each user sends a random 1–5 requests from its own 203.0.x.x simulated IP.
`;

const randInt = (min, max) => min + crypto.randomInt(max - min + 1);
const ipFor = user => `203.0.${Math.floor(user / 254) % 254}.${(user % 254) + 1}`;
const percentile = (a, p) => a.length ? Number(a[Math.ceil(p * a.length) - 1].toFixed(2)) : null;

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) { console.log(help); return; }
  const architectureAliases = {
    adaptive: 'AdaptiveDDoSDefence',
    adaptiveddosdefence: 'AdaptiveDDoSDefence',
    'adaptive-ddos-defence': 'AdaptiveDDoSDefence',
    multileveldefence: 'MultiLevelDefence',
    'multi-level-defence': 'MultiLevelDefence',
    'multi-level': 'MultiLevelDefence',
    multilevel: 'MultiLevelDefence',
    'round-robin': 'RoundRobin',
    roundrobin: 'RoundRobin'
  };
  const architecture = architectureAliases[options.architecture?.toLowerCase()];
  if (!architecture) throw new Error('Specify --architecture AdaptiveDDoSDefence, MultiLevelDefence, or RoundRobin.');
  const base = new URL(options.url || process.env.BASE_URL || 'http://127.0.0.1:8080');
  if (!['localhost', '127.0.0.1', '::1'].includes(base.hostname)) throw new Error('Refusing non-local target.');
  const users = int(options.users, 30, '--users', 500);
  const concurrency = int(options.concurrency, 10, '--concurrency', 50);
  const workMs = int(options['work-ms'], 10, '--work-ms', 1000);
  const timeoutMs = int(options['timeout-ms'], 10000, '--timeout-ms', 120000);
  const statusCodes = {}, backendDistribution = {}, failures = [], latencies = [];
  const requestsPerIp = {};
  let successful = 0, sent = 0, finishedUsers = 0, cursor = 0;
  const startedAt = new Date();
  const tStart = performance.now();
  console.log(`Genuine-user simulation: ${users} users, concurrency=${concurrency}; unique IP range 203.0.0.0/16`);

  const workers = Array.from({ length: Math.min(users, concurrency) }, async () => {
    while (true) {
      const userNo = cursor++;
      if (userNo >= users) return;
      const ip = ipFor(userNo);
      const requestCount = randInt(1, 5);
      requestsPerIp[ip] = requestCount;
      console.log(`[USER] ${userNo + 1}/${users} ip=${ip} plannedRequests=${requestCount}`);
      for (let j = 0; j < requestCount; j++) {
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), timeoutMs);
        const t0 = performance.now();
        sent++;
        let status = 'NETWORK_ERROR';
        try {
          const response = await fetch(new URL(`/work?ms=${workMs}`, base), {
            headers: { 'x-forwarded-for': ip, 'x-request-id': crypto.randomUUID(), accept: 'application/json' },
            signal: abort.signal
          });
          status = String(response.status);
          const body = await response.text();
          const elapsed = performance.now() - t0;
          latencies.push(elapsed);
          statusCodes[status] = (statusCodes[status] || 0) + 1;
          let payload;
          try { payload = JSON.parse(body); } catch {}
          const backend = payload?.container || 'unknown';
          backendDistribution[backend] = (backendDistribution[backend] || 0) + 1;
          if (response.ok) successful++;
          else failures.push({ ip, userNo: userNo + 1, requestNo: j + 1, status, latencyMs: Number(elapsed.toFixed(2)) });
          console.log(`[REQUEST] ip=${ip} request=${j + 1}/${requestCount} status=${status} backend=${backend} latency=${elapsed.toFixed(2)}ms`);
        } catch (error) {
          const elapsed = performance.now() - t0;
          statusCodes[status] = (statusCodes[status] || 0) + 1;
          failures.push({ ip, userNo: userNo + 1, requestNo: j + 1, status, error: error.name === 'AbortError' ? 'timeout' : error.message, latencyMs: Number(elapsed.toFixed(2)) });
          console.log(`[REQUEST] ip=${ip} request=${j + 1}/${requestCount} status=${status} error=${error.name === 'AbortError' ? 'timeout' : error.message}`);
        } finally { clearTimeout(timer); }
        if (j + 1 < requestCount) {
          const pauseMs = randInt(0, 100);
          console.log(`[THINK] ip=${ip} waiting=${pauseMs}ms`);
          await new Promise(resolve => setTimeout(resolve, pauseMs));
        }
      }
      finishedUsers++;
    }
  });
  await Promise.all(workers);
  const durationMs = performance.now() - tStart;
  latencies.sort((a, b) => a - b);
  const report = {
    type: 'genuine-users', architecture, startedAt: startedAt.toISOString(), finishedAt: new Date().toISOString(), target: base.origin,
    workload: { users, finishedUsers, concurrency, requestsPerUser: 'random 1-5', interRequestPauseMs: 'random 0-100', simulatedIpRange: '203.0.0.0/16', workMs, timeoutMs },
    results: { sent, successful, failed: sent - successful, statusCodes, backendDistribution,
      responseTimeMs: { average: latencies.length ? Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2)) : null, p50: percentile(latencies, .5), p95: percentile(latencies, .95), max: latencies.length ? Number(latencies.at(-1).toFixed(2)) : null },
      durationMs: Number(durationMs.toFixed(2)), throughputRequestsPerSecond: Number((sent / (durationMs / 1000)).toFixed(2)), requestsPerIp },
    failures
  };
  const resultFolder = architecture === 'AdaptiveDDoSDefence'
    ? 'AdaptiveDDoSDefenseResult'
    : architecture === 'MultiLevelDefence'
      ? 'MultiLevelDefenseResults'
      : 'RoundRobinResult';
  const resultDir = path.join(__dirname, 'results', resultFolder);
  fs.mkdirSync(resultDir, { recursive: true });
  const filename = `${architecture}-genuine-users-${startedAt.toISOString().replace(/[:.]/g, '-')}.json`;
  fs.writeFileSync(path.join(resultDir, filename), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\nGenuine-user report: Scripts/results/${resultFolder}/${filename}`);
  console.log(JSON.stringify(report.results, null, 2));
}

main().catch(error => { console.error(`${error.message}\n\n${help}`); process.exitCode = 2; });
