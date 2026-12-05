'use strict';

/**
 * Application server prototype for the adaptive resource-aware DDoS defense
 * research system. Runs identically in all four backend containers (c1..c4);
 * identity comes from environment variables set in docker-compose.yml.
 *
 * Endpoints:
 *   GET /health     -> lightweight JSON payload used by HAProxy health checks
 *   GET /work?ms=N  -> synchronous CPU burst for controlled load experiments;
 *                      clamped to [0, MAX_WORK_MS] (100 ms by default)
 *   anything else   -> JSON payload identifying this backend
 */

const http = require('http');

const APP_NAME = process.env.APP_NAME || 'unknown';
const APP_ROLE = process.env.APP_ROLE || 'unspecified';
const PORT = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
const MAX_WORK_MS = Math.min(
  Math.max(Number.parseInt(process.env.MAX_WORK_MS || '100', 10) || 100, 1),
  1000
);

const ROUND = (v, digits) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

/**
 * Burns CPU synchronously for ~ms milliseconds. The arithmetic keeps the V8
 * engine busy (no I/O sleeps) so that /work?ms=N produces measurable host CPU
 * usage in the container.
 */
// function burnCpu(ms) {
//   if (ms <= 0) return 0;
//   const deadlineNanos = process.hrtime.bigint() + BigInt(ms) * 1000000n;
//   let sink = 1;
//   while (process.hrtime.bigint() < deadlineNanos) {
//     sink = (sink * 1103515245 + 12345) & 0x7fffffff;
//   }
//   return sink;
// }

/**
 * Burns CPU for approximately 45% of the requested duration.
 * The remaining time is spent yielding the CPU to the operating system.
 *
 * Example:
 *   Requested 100 ms -> approximately 45 ms CPU work
 *   Requested 200 ms -> approximately 90 ms CPU work
 *   Requested 700 ms -> approximately 315 ms CPU work
 */
function burnCpu(ms) {
  if (ms <= 0) return 0;

  const CPU_WORK_RATIO = 0.45;
  const actualWorkMs = Math.max(1, Math.floor(ms * CPU_WORK_RATIO));

  const deadlineNanos =
    process.hrtime.bigint() + BigInt(actualWorkMs) * 1000000n;

  let sink = 1;

  while (process.hrtime.bigint() < deadlineNanos) {
    sink = (sink * 1103515245 + 12345) & 0x7fffffff;
  }

  return sink;
}

function handleRequest(req, res) {
  const startedNanos = process.hrtime.bigint();
  const url = new URL(req.url, 'http://localhost');

  let workMs = 0;
  if (url.pathname === '/work') {
    const raw = Number.parseInt(url.searchParams.get('ms') || '0', 10);
    workMs = Number.isNaN(raw) ? 0 : Math.min(Math.max(raw, 0), MAX_WORK_MS);
    burnCpu(workMs); // synchronous burst: the event loop is blocked on purpose
  }

  const processingMs = ROUND(Number(process.hrtime.bigint() - startedNanos) / 1e6, 3);
  const payload = {
    container: APP_NAME,
    role: APP_ROLE,
    path: url.pathname,
    timestamp: new Date().toISOString(),
    processingMs
  };
  if (url.pathname === '/work') payload.workMs = workMs;

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));

  // Basic request log to stdout (visible via `docker compose logs <service>`).
  console.log(JSON.stringify({
    container: APP_NAME,
    method: req.method,
    path: url.pathname,
    workMs,
    processingMs: payload.processingMs,
    timestamp: payload.timestamp
  }));
}

const server = http.createServer(handleRequest);

server.listen(PORT, '0.0.0.0', () => {
  console.log(JSON.stringify({
    event: 'listening',
    container: APP_NAME,
    role: APP_ROLE,
    port: PORT
  }));
});

function shutdown(signal) {
  console.log(JSON.stringify({ event: 'shutdown', signal, container: APP_NAME }));
  server.close(() => process.exit(0));
  // Do not hang on in-flight keep-alive connections during tests.
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
