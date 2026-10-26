'use strict';

/**
 * Minimal bounded load generator for the adaptive DDoS defense prototype.
 *
 * Usage:
 *   node tools/loadgen.js [host] [totalRequests] [workers] [workMs]
 * Example:
 *   node tools/loadgen.js 127.0.0.1 800 12 100
 *
 * It opens `workers` persistent HTTP/1.1 sockets (keep-alive), interleaves
 * `totalRequests` requests over them, and prints a JSON summary with status
 * codes, per-backend distribution (parsed from the response body), and
 * latency percentiles (p50/p95/max).
 *
 * Why not a curl/xargs loop? Some isolated environments stall when many
 * one-shot curl processes open short-lived connections to a published port
 * at once. A single Node process with a bounded keep-alive pool is
 * reproducible everywhere and still exercises the per-IP ask rate: all
 * sockets share one source IP, so the tracked rate climbs together.
 */

const http = require('http');

const [,, hostArg, totalArg, workersArg, msArg] = process.argv;
const HOST = hostArg || '127.0.0.1';
const PORT = 8080;
const TOTAL = parseInt(totalArg || '100', 10);
const WORKERS = Math.max(1, parseInt(workersArg || '8', 10));
const WORK_MS = parseInt(msArg || '0', 10);
const REQUEST_TIMEOUT_MS = 8000;
const RUN_TIMEOUT_MS = 180000;

const agent = new http.Agent({
  keepAlive: true,
  maxSockets: WORKERS,
  keepAliveMsecs: 30000
});

const results = { ok: 0, fail: 0, codes: {}, containers: {}, latencies: [] };
let sent = 0;
let inFlight = 0;

function launchOne() {
  if (sent >= TOTAL) return;
  sent++;
  inFlight++;
  const started = Date.now();
  const path = WORK_MS > 0 ? `/work?ms=${WORK_MS}` : '/';
  const req = http.request(
    { host: HOST, port: PORT, path, agent, timeout: REQUEST_TIMEOUT_MS },
    (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        inFlight--;
        const code = res.statusCode;
        results.codes[code] = (results.codes[code] || 0) + 1;
        if (code === 200) {
          results.ok++;
          results.latencies.push(Date.now() - started);
          try {
            const json = JSON.parse(body);
            results.containers[json.container] =
              (results.containers[json.container] || 0) + 1;
          } catch {}
        } else {
          results.fail++;
        }
        launchOne();
      });
    }
  );
  req.on('timeout', () => req.destroy());
  req.on('error', () => {
    inFlight--;
    results.fail++;
    results.codes.err = (results.codes.err || 0) + 1;
    launchOne();
  });
  req.end();
}

for (let i = 0; i < Math.min(WORKERS, TOTAL); i++) launchOne();

const t0 = Date.now();
const summaryTimer = setInterval(() => {
  if (inFlight <= 0 && sent >= TOTAL) {
    clearInterval(summaryTimer);
    agent.destroy();
    const lat = results.latencies.sort((a, b) => a - b);
    const pick = (q) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(q * lat.length))] : null);
    console.log(JSON.stringify({
      durationMs: Date.now() - t0,
      total: TOTAL,
      ok: results.ok,
      fail: results.fail,
      codes: results.codes,
      containers: results.containers,
      latencyMs: { p50: pick(0.5), p95: pick(0.95), max: lat.length ? lat[lat.length - 1] : null }
    }));
    process.exit(0);
  }
}, 200);

setTimeout(() => {
  clearInterval(summaryTimer);
  console.log(JSON.stringify({ runTimeout: true, partial: { sent, ok: results.ok, fail: results.fail, codes: results.codes, containers: results.containers } }));
  process.exit(1);
}, RUN_TIMEOUT_MS);
