'use strict';

const http = require('node:http');

const [
  ,
  ,
  hostArg,
  portArg,
  clientCountArg,
  workersArg,
  workMsArg,
  intervalMsArg
] = process.argv;

const HOST = hostArg || '127.0.0.1';
const PORT = Number.parseInt(portArg || '8080', 10);
const CLIENT_COUNT = Math.max(
  1,
  Math.min(100, Number.parseInt(clientCountArg || '50', 10))
);
const WORKERS = Math.max(
  1,
  Math.min(100, Number.parseInt(workersArg || '20', 10))
);
const WORK_MS = Math.max(
  0,
  Math.min(1000, Number.parseInt(workMsArg || '700', 10))
);
const INTERVAL_MS = Math.max(
  0,
  Number.parseInt(intervalMsArg || '10', 10)
);

const REQUEST_TIMEOUT_MS = 15000;
const REPORT_INTERVAL_MS = 5000;

const agent = new http.Agent({
  keepAlive: true,
  maxSockets: WORKERS,
  maxFreeSockets: WORKERS
});

const clients = Array.from({ length: CLIENT_COUNT }, (_, i) => ({
  label: `client-${String(i + 1).padStart(3, '0')}`,
  completed: 0,
  nextDueAt: 0
}));

const stats = {
  sent: 0,
  completed: 0,
  ok: 0,
  fail: 0,
  active: 0,
  codes: {},
  backends: {},
  latencies: []
};

let stopping = false;
let scheduleIndex = 0;

function launchRequest(client) {
  if (stopping || stats.active >= WORKERS) return;

  const started = Date.now();
  const requestNumber = client.completed + 1;

  stats.sent++;
  stats.active++;

  let finished = false;

  function finish() {
    if (finished) return;
    finished = true;

    stats.active--;
    stats.completed++;

    if (!stopping) {
      setImmediate(schedule);
    }
  }

  const req = http.request(
    {
      host: HOST,
      port: PORT,
      path: WORK_MS > 0 ? `/work?ms=${WORK_MS}` : '/',
      method: 'GET',
      agent,
      timeout: REQUEST_TIMEOUT_MS,
      headers: {
        'X-Lab-Client-Label': client.label,
        'X-Lab-Request-Number': String(requestNumber),
        'Connection': 'keep-alive'
      }
    },
    (res) => {
      let body = '';

      res.on('data', chunk => {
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
            const name = json.container || 'unknown';

            stats.backends[name] = (stats.backends[name] || 0) + 1;
          } catch {
            // Response wasn't JSON; status and latency are still recorded.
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

function schedule() {
  if (stopping || stats.active >= WORKERS) return;

  const now = Date.now();

  for (let i = 0; i < CLIENT_COUNT && stats.active < WORKERS; i++) {
    const client = clients[scheduleIndex % CLIENT_COUNT];
    scheduleIndex++;

    if (client.nextDueAt > now) continue;

    launchRequest(client);
    client.nextDueAt = now + INTERVAL_MS;
  }
}

function percentile(values, fraction) {
  if (!values.length) return null;

  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.floor(fraction * sorted.length)
  );

  return sorted[index];
}

function report() {
  console.log(JSON.stringify({
    timestamp: new Date().toISOString(),
    clients: CLIENT_COUNT,
    maxConcurrentRequests: WORKERS,
    cpuWorkMs: WORK_MS,
    intervalMs: INTERVAL_MS,
    sent: stats.sent,
    completed: stats.completed,
    inFlight: stats.active,
    successful: stats.ok,
    failed: stats.fail,
    statusCodes: stats.codes,
    backendDistribution: stats.backends,
    latencyMs: {
      p50: percentile(stats.latencies, 0.50),
      p95: percentile(stats.latencies, 0.95),
      max: stats.latencies.length
        ? Math.max(...stats.latencies)
        : null
    }
  }));

  // Keep memory bounded during long experiments.
  stats.latencies = stats.latencies.slice(-5000);
}

const reportTimer = setInterval(report, REPORT_INTERVAL_MS);

function shutdown() {
  if (stopping) return;
  stopping = true;

  console.log('\nStopping generator...');

  clearInterval(reportTimer);
  clearInterval(schedulerTimer);

  const deadline = Date.now() + REQUEST_TIMEOUT_MS + 1000;

  const waitTimer = setInterval(() => {
    if (stats.active === 0 || Date.now() >= deadline) {
      clearInterval(waitTimer);
      agent.destroy();
      report();
      process.exit(0);
    }
  }, 100);
}

const schedulerTimer = setInterval(schedule, 2);

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

console.log('Starting controlled heavy-load test');
console.log({
  host: HOST,
  port: PORT,
  clients: CLIENT_COUNT,
  maxConcurrentRequests: WORKERS,
  cpuWorkMs: WORK_MS,
  intervalMs: INTERVAL_MS
});

schedule();