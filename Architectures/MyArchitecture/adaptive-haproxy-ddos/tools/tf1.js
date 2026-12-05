'use strict';

const http = require('node:http');
const { assignSourceIps } = require('./source-ips');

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

const SOURCE_IPS_REQUESTED = process.argv.includes('source-ips');
if (SOURCE_IPS_REQUESTED && HOST !== 'haproxy') {
  console.error('source-ips mode must run inside the Compose test container and target haproxy.');
  process.exit(2);
}
const sourceIps = SOURCE_IPS_REQUESTED
  ? assignSourceIps(CLIENT_COUNT, HOST)
  : [];

const REQUEST_TIMEOUT_MS = 15000;
const REPORT_INTERVAL_MS = 5000;

const agent = new http.Agent({
  keepAlive: true,
  maxSockets: WORKERS,
  maxFreeSockets: WORKERS
});

const clients = Array.from({ length: CLIENT_COUNT }, (_, i) => ({
  label: `client-${String(i + 1).padStart(3, '0')}`,
  sourceIp: sourceIps[i],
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

// ============================================================
// REQUEST HANDLING
// ============================================================

function launchRequest(client) {
  if (stopping || stats.active >= WORKERS) return;

  const started = Date.now();
  const requestNumber = client.completed + 1;
  const requestId = `${client.label}-req-${requestNumber}`;

  const path = WORK_MS > 0
    ? `/work?ms=${WORK_MS}`
    : '/';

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
      path,
      method: 'GET',
      agent,
      localAddress: client.sourceIp,
      timeout: REQUEST_TIMEOUT_MS,
      headers: {
        'X-Lab-Client-Label': client.label,
        'X-Lab-Request-Number': String(requestNumber),
        'X-Lab-Request-Id': requestId,
        'Connection': 'keep-alive'
      }
    },
    (res) => {
      let body = '';

      res.setEncoding('utf8');

      res.on('data', chunk => {
        body += chunk;
      });

      res.on('end', () => {
        const latencyMs = Date.now() - started;
        const code = res.statusCode || 0;

        stats.codes[code] = (stats.codes[code] || 0) + 1;

        let container = 'UNKNOWN';
        let responseData = null;

        try {
          responseData = JSON.parse(body);

          container =
            responseData.container ||
            responseData.backend ||
            responseData.appName ||
            'UNKNOWN';
        } catch {
          // The response was not valid JSON.
        }

        if (code === 200) {
          stats.ok++;
          stats.latencies.push(latencyMs);

          if (container !== 'UNKNOWN') {
            stats.backends[container] =
              (stats.backends[container] || 0) + 1;
          }
        } else {
          stats.fail++;
        }

        // Print every completed request and its backend.
        console.log(
          `[REQUEST] ` +
          `ID=${requestId} | ` +
          `Client=${client.label} | ` +
          `SourceIP=${client.sourceIp || 'default'} | ` +
          `RequestNo=${requestNumber} | ` +
          `Path=${path} | ` +
          `Container=${container} | ` +
          `Status=${code} | ` +
          `Latency=${latencyMs}ms`
        );

        if (container === 'UNKNOWN') {
          console.log(
            `[WARNING] ${requestId}: Container identity was not found in response body.`
          );
        }

        client.completed++;
        finish();
      });
    }
  );

  req.on('timeout', () => {
    req.destroy(new Error('request timeout'));
  });

  req.on('error', (error) => {
    stats.fail++;
    stats.codes.err = (stats.codes.err || 0) + 1;

    console.log(
      `[REQUEST ERROR] ` +
      `ID=${requestId} | ` +
      `Client=${client.label} | ` +
      `Path=${path} | ` +
      `Error=${error.message} | ` +
      `Latency=${Date.now() - started}ms`
    );

    finish();
  });

  req.end();
}

// ============================================================
// REQUEST SCHEDULER
// ============================================================

function schedule() {
  if (stopping || stats.active >= WORKERS) return;

  const now = Date.now();

  for (
    let i = 0;
    i < CLIENT_COUNT && stats.active < WORKERS;
    i++
  ) {
    const client = clients[scheduleIndex % CLIENT_COUNT];
    scheduleIndex++;

    if (client.nextDueAt > now) continue;

    launchRequest(client);
    client.nextDueAt = now + INTERVAL_MS;
  }
}

// ============================================================
// LATENCY PERCENTILES
// ============================================================

function percentile(values, fraction) {
  if (!values.length) return null;

  const sorted = [...values].sort((a, b) => a - b);

  const index = Math.min(
    sorted.length - 1,
    Math.floor(fraction * sorted.length)
  );

  return sorted[index];
}

// ============================================================
// REPORTING
// ============================================================

function report() {
  const latencyValues = stats.latencies;

  console.log('\n========== LOAD TEST REPORT ==========');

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
      p50: percentile(latencyValues, 0.50),
      p95: percentile(latencyValues, 0.95),
      max: latencyValues.length
        ? Math.max(...latencyValues)
        : null
    }
  }, null, 2));

  console.log('======================================\n');

  // Keep memory bounded during long experiments.
  stats.latencies = stats.latencies.slice(-5000);
}

// ============================================================
// SHUTDOWN
// ============================================================

const reportTimer = setInterval(report, REPORT_INTERVAL_MS);

let schedulerTimer;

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

      console.log('\n========== FINAL CONTAINER COUNTS ==========');

      for (const [container, count] of Object.entries(stats.backends)) {
        console.log(`${container}: ${count} successful requests`);
      }

      console.log('============================================');

      process.exit(0);
    }
  }, 100);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// ============================================================
// START
// ============================================================

schedulerTimer = setInterval(schedule, 2);

console.log('Starting controlled heavy-load test');

console.log({
  host: HOST,
  port: PORT,
  clients: CLIENT_COUNT,
  maxConcurrentRequests: WORKERS,
  cpuWorkMs: WORK_MS,
  intervalMs: INTERVAL_MS,
  sourceIpCount: sourceIps.length || 1
});

if (!SOURCE_IPS_REQUESTED && (HOST === '127.0.0.1' || HOST === 'localhost')) {
  console.warn('All virtual clients use the same host connection source IP; HAProxy will aggregate their request rates. Use the Compose loadgen source-ips mode for distinct source IPs.');
}

console.log('Per-request container logging: ENABLED\n');

schedule();
