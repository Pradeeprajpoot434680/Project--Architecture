'use strict';

const http = require('node:http');
const { assignSourceIps } = require('./source-ips');

// ============================================================
// COMMAND-LINE ARGUMENTS
// ============================================================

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

// ============================================================
// SOURCE IP CONFIGURATION
// ============================================================

const SOURCE_IPS_REQUESTED =
  process.argv.includes('source-ips');

if (SOURCE_IPS_REQUESTED && HOST !== 'haproxy') {

  console.error(
    'ERROR: source-ips mode must run inside the Compose test container and target haproxy.'
  );

  process.exit(2);
}

let sourceIps = [];

if (SOURCE_IPS_REQUESTED) {

  sourceIps = assignSourceIps(CLIENT_COUNT, HOST);

  if (
    !Array.isArray(sourceIps) ||
    sourceIps.length !== CLIENT_COUNT
  ) {

    console.error(
      'ERROR: Invalid source IP assignment.'
    );

    process.exit(2);
  }

  if (new Set(sourceIps).size !== CLIENT_COUNT) {

    console.error(
      'ERROR: Duplicate source IP addresses detected.'
    );

    process.exit(2);
  }

}

// ============================================================
// CLIENT CONFIGURATION
// ============================================================

const clients = Array.from(
  { length: CLIENT_COUNT },
  (_, index) => ({

    label:
      `client-${String(index + 1).padStart(3, '0')}`,

    sourceIp:
      SOURCE_IPS_REQUESTED
        ? sourceIps[index]
        : undefined,

    completed: 0,

    nextDueAt: 0,

    agent: new http.Agent({

      keepAlive: true,

      maxSockets: 1,

      maxFreeSockets: 1

    })

  })
);

// ============================================================
// STATISTICS
// ============================================================

const stats = {

  sent: 0,

  completed: 0,

  ok: 0,

  fail: 0,

  active: 0,

  codes: {},

  backends: {},

  sourceIps: {},

  latencies: []

};

let stopping = false;

let scheduleIndex = 0;

// ============================================================
// HELPER FUNCTIONS
// ============================================================

function percentile(values, fraction) {

  if (!values.length) {
    return null;
  }

  const sorted = [...values].sort(
    (a, b) => a - b
  );

  const index = Math.min(
    sorted.length - 1,
    Math.floor(fraction * sorted.length)
  );

  return sorted[index];

}

// ============================================================
// REQUEST HANDLING
// ============================================================

function launchRequest(client) {

  if (stopping || stats.active >= WORKERS) {
    return;
  }

  const started = Date.now();

  const requestNumber = client.completed + 1;

  const requestId =
    `${client.label}-req-${requestNumber}`;

  const path = WORK_MS > 0
    ? `/work?ms=${WORK_MS}`
    : '/';

  stats.sent++;

  stats.active++;

  let finished = false;

  let actualSourceIP = 'UNKNOWN';

  // ----------------------------------------------------------
  // REQUEST OPTIONS
  // ----------------------------------------------------------

  const requestOptions = {

    host: HOST,

    port: PORT,

    path,

    method: 'GET',

    agent: client.agent,

    timeout: REQUEST_TIMEOUT_MS,

    headers: {

      'X-Lab-Client-Label':
        client.label,

      'X-Lab-Request-Number':
        String(requestNumber),

      'X-Lab-Request-Id':
        requestId,

      'Connection':
        'keep-alive'

    }

  };

  // Bind the TCP connection to the assigned source IP.
  // HAProxy identifies the client using the TCP source IP.

  if (client.sourceIp) {

    requestOptions.localAddress =
      client.sourceIp;

  }

  // ----------------------------------------------------------
  // FINISH REQUEST
  // ----------------------------------------------------------

  function finish(result) {

    if (finished) {
      return;
    }

    finished = true;

    const latencyMs =
      Date.now() - started;

    const status =
      result.status ?? 'ERROR';

    const container =
      result.backend || 'UNKNOWN';

    const sourceIP =
      actualSourceIP !== 'UNKNOWN'
        ? actualSourceIP
        : client.sourceIp || 'UNKNOWN';

    stats.active--;

    stats.completed++;

    const statusKey = String(status);

    stats.codes[statusKey] =
      (stats.codes[statusKey] || 0) + 1;

    if (
      typeof status === 'number' &&
      status === 200
    ) {

      stats.ok++;

      stats.latencies.push(latencyMs);

      if (container !== 'UNKNOWN') {

        stats.backends[container] =
          (stats.backends[container] || 0) + 1;

      }

    } else {

      stats.fail++;

    }

    // Track requests by actual local TCP source IP.

    stats.sourceIps[sourceIP] =
      (stats.sourceIps[sourceIP] || 0) + 1;

    // --------------------------------------------------------
    // PER-REQUEST LOGGING
    // --------------------------------------------------------

    console.log(JSON.stringify({

      event: 'request_completed',

      timestamp: new Date().toISOString(),

      requestId,

      client: client.label,

      configuredSourceIP:
        client.sourceIp || 'OS-selected',

      actualTCPSourceIP:
        sourceIP,

      destination:
        `${HOST}:${PORT}`,

      requestNumber,

      path,

      backend:
        container,

      status,

      latencyMs

    }));

    client.completed++;

    if (!stopping) {

      setImmediate(schedule);

    }

  }

  // ----------------------------------------------------------
  // HTTP REQUEST
  // ----------------------------------------------------------

  const req = http.request(
    requestOptions,
    res => {

      let body = '';

      res.setEncoding('utf8');

      res.on('data', chunk => {

        body += chunk;

      });

      res.on('end', () => {

        let container = 'UNKNOWN';

        try {

          const responseData =
            JSON.parse(body);

          container =
            responseData.container ||
            responseData.backend ||
            responseData.appName ||
            'UNKNOWN';

        } catch {

          // Response was not JSON.

        }

        finish({

          status: res.statusCode,

          backend: container

        });

      });

      res.on('error', error => {

        finish({

          status: 'ERROR',

          error: error.message

        });

      });

    }
  );

  // ----------------------------------------------------------
  // CAPTURE ACTUAL TCP SOURCE IP
  // ----------------------------------------------------------

  req.on('socket', socket => {

    const captureSourceIP = () => {

      actualSourceIP =
        socket.localAddress || 'UNKNOWN';

    };

    if (socket.connecting) {

      socket.once(
        'connect',
        captureSourceIP
      );

    } else {

      // Existing keep-alive connection.

      captureSourceIP();

    }

  });

  // ----------------------------------------------------------
  // TIMEOUT HANDLING
  // ----------------------------------------------------------

  req.on('timeout', () => {

    req.destroy(
      new Error('Request timeout')
    );

  });

  // ----------------------------------------------------------
  // ERROR HANDLING
  // ----------------------------------------------------------

  req.on('error', error => {

    console.error(JSON.stringify({

      event: 'request_error',

      timestamp: new Date().toISOString(),

      requestId,

      client: client.label,

      configuredSourceIP:
        client.sourceIp || 'OS-selected',

      actualTCPSourceIP:
        actualSourceIP,

      destination:
        `${HOST}:${PORT}`,

      requestNumber,

      error:
        error.message,

      latencyMs:
        Date.now() - started

    }));

    finish({

      status: 'ERROR'

    });

  });

  req.end();

}

// ============================================================
// REQUEST SCHEDULER
// ============================================================

function schedule() {

  if (stopping || stats.active >= WORKERS) {
    return;
  }

  const now = Date.now();

  let checked = 0;

  while (
    checked < CLIENT_COUNT &&
    stats.active < WORKERS
  ) {

    const client =
      clients[scheduleIndex % CLIENT_COUNT];

    scheduleIndex++;

    checked++;

    if (client.nextDueAt > now) {
      continue;
    }

    launchRequest(client);

    client.nextDueAt =
      now + INTERVAL_MS;

  }

}

// ============================================================
// REPORTING
// ============================================================

function report() {

  const values = stats.latencies;

  const average = values.length
    ? values.reduce(
        (sum, value) => sum + value,
        0
      ) / values.length
    : null;

  console.log(
    '\n========== LOAD TEST REPORT ==========\n'
  );

  console.log(JSON.stringify({

    timestamp:
      new Date().toISOString(),

    clients:
      CLIENT_COUNT,

    distinctConfiguredSourceIPs:
      new Set(
        clients
          .map(client => client.sourceIp)
          .filter(Boolean)
      ).size,

    maxConcurrentRequests:
      WORKERS,

    cpuWorkMs:
      WORK_MS,

    intervalMs:
      INTERVAL_MS,

    sent:
      stats.sent,

    completed:
      stats.completed,

    inFlight:
      stats.active,

    successful:
      stats.ok,

    failed:
      stats.fail,

    statusCodes:
      stats.codes,

    backendDistribution:
      stats.backends,

    requestsPerActualSourceIP:
      stats.sourceIps,

    latencyMs: {

      average:
        average === null
          ? null
          : Number(average.toFixed(2)),

      p50:
        percentile(values, 0.50),

      p95:
        percentile(values, 0.95),

      max:
        values.length
          ? Math.max(...values)
          : null

    }

  }, null, 2));

  console.log(
    '======================================\n'
  );

  // Keep memory bounded.

  stats.latencies =
    stats.latencies.slice(-5000);

}

// ============================================================
// SHUTDOWN
// ============================================================

const reportTimer = setInterval(
  report,
  REPORT_INTERVAL_MS
);

const schedulerTimer = setInterval(
  schedule,
  2
);

function shutdown() {

  if (stopping) {
    return;
  }

  stopping = true;

  console.log(
    '\nStopping load generator...'
  );

  clearInterval(reportTimer);

  clearInterval(schedulerTimer);

  const deadline =
    Date.now() + REQUEST_TIMEOUT_MS + 1000;

  const waitTimer = setInterval(() => {

    if (
      stats.active === 0 ||
      Date.now() >= deadline
    ) {

      clearInterval(waitTimer);

      // Close every client's HTTP connection pool.

      for (const client of clients) {

        client.agent.destroy();

      }

      report();

      console.log(
        '\n========== FINAL CONTAINER COUNTS =========='
      );

      for (
        const [container, count]
        of Object.entries(stats.backends)
      ) {

        console.log(
          `${container}: ${count} successful requests`
        );

      }

      console.log(
        '============================================'
      );

      process.exit(0);

    }

  }, 100);

}

process.on('SIGINT', shutdown);

process.on('SIGTERM', shutdown);

// ============================================================
// START
// ============================================================

console.log(
  '\nStarting controlled load test...\n'
);

console.log({

  host: HOST,

  port: PORT,

  clients: CLIENT_COUNT,

  maxConcurrentRequests:
    WORKERS,

  cpuWorkMs:
    WORK_MS,

  intervalMs:
    INTERVAL_MS,

  sourceIpMode:
    SOURCE_IPS_REQUESTED
      ? 'TCP localAddress'
      : 'OS-selected',

  sourceIpCount:
    sourceIps.length || 1

});

if (!SOURCE_IPS_REQUESTED) {

  console.warn(
    'WARNING: All clients may use the same default source IP. HAProxy may aggregate their request rates.'
  );

}

console.log(
  'Actual TCP source IP logging: ENABLED'
);

console.log(
  'Per-request backend logging: ENABLED\n'
);

schedule();
