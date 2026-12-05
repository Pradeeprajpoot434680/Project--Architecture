'use strict';

const http = require('node:http');
const net = require('node:net');
const { assignSourceIps } = require('./source-ips');

// ============================================================
// COMMAND-LINE ARGUMENTS
// ============================================================

const [
  ,
  ,
  hostArg,
  portArg,
  sessionCountArg,
  concurrencyArg,
  sourceIpsArg
] = process.argv;

const HOST = hostArg || '127.0.0.1';
const PORT = Number.parseInt(portArg || '8080', 10);

const SESSION_COUNT = Math.max(
  1,
  Math.min(254, Number.parseInt(sessionCountArg || '30', 10))
);

const MAX_CONCURRENCY = Math.max(
  1,
  Math.min(254, Number.parseInt(concurrencyArg || '5', 10))
);

// ============================================================
// WORKLOAD CONFIGURATION
// ============================================================

const MIN_REQUESTS_PER_SESSION = 1;
const MAX_REQUESTS_PER_SESSION = 5;

const MIN_THINK_TIME_MS = 1000;
const MAX_THINK_TIME_MS = 3000;

const MIN_ARRIVAL_DELAY_MS = 300;
const MAX_ARRIVAL_DELAY_MS = 1000;

const REQUEST_TIMEOUT_MS = 10000;

// ============================================================
// SOURCE IP CONFIGURATION
// ============================================================

// Supported modes:
//
// 1. source-ips
//    Uses assignSourceIps() inside Docker Compose.
//
// 2. Comma-separated IPs
//    Uses explicitly supplied local IP addresses.
//
// 3. No argument
//    Uses the operating system's default source IP.
//
// No fake X-Forwarded-For addresses are generated.

let SOURCE_IPS = [];

if (sourceIpsArg === 'source-ips') {

  if (HOST !== 'haproxy') {
    console.error(
      'ERROR: source-ips mode must run inside the Compose test container and target haproxy.'
    );

    process.exit(2);
  }

  SOURCE_IPS = assignSourceIps(SESSION_COUNT, HOST);

} else if (sourceIpsArg) {

  SOURCE_IPS = [
    ...new Set(
      sourceIpsArg
        .split(',')
        .map(ip => ip.trim())
        .filter(Boolean)
    )
  ];
}

// Validate source IP addresses.

for (const ip of SOURCE_IPS) {

  if (net.isIP(ip) === 0) {
    console.error(`ERROR: Invalid source IP: ${ip}`);
    process.exit(2);
  }
}

// Require one distinct source IP per session.

if (SOURCE_IPS.length > 0) {

  if (SOURCE_IPS.length < SESSION_COUNT) {

    console.error(
      `ERROR: ${SESSION_COUNT} sessions require at least ${SESSION_COUNT} distinct source IPs.`
    );

    process.exit(2);
  }

  if (new Set(SOURCE_IPS).size !== SOURCE_IPS.length) {

    console.error(
      'ERROR: Duplicate source IP addresses detected.'
    );

    process.exit(2);
  }

}

// ============================================================
// CLIENT SESSION CREATION
// ============================================================

const sessions = Array.from(
  { length: SESSION_COUNT },
  (_, index) => {

    const sourceIp = SOURCE_IPS.length
      ? SOURCE_IPS[index]
      : undefined;

    return {

      id: index + 1,

      label:
        `session-${String(index + 1).padStart(3, '0')}`,

      sourceIp,

      requestCount: randomInt(
        MIN_REQUESTS_PER_SESSION,
        MAX_REQUESTS_PER_SESSION
      ),

      completedRequests: 0,

      // Each session gets its own connection pool.
      // This keeps source-IP connection handling isolated.
      agent: new http.Agent({
        keepAlive: true,
        maxSockets: 1,
        maxFreeSockets: 1
      })
    };
  }
);

// ============================================================
// STATISTICS
// ============================================================

const stats = {

  startedSessions: 0,
  completedSessions: 0,

  sent: 0,
  successful: 0,
  failed: 0,

  activeSessions: 0,

  statusCodes: {},
  backends: {},
  sourceIpCounts: {},

  latencies: []
};

let stopping = false;

// ============================================================
// HELPER FUNCTIONS
// ============================================================

function sleep(ms) {

  return new Promise(resolve => {
    setTimeout(resolve, ms);
  });

}

function randomInt(min, max) {

  return Math.floor(
    Math.random() * (max - min + 1)
  ) + min;

}

function percentile(values, fraction) {

  if (!values.length) {
    return null;
  }

  const sorted = [...values].sort(
    (a, b) => a - b
  );

  const index = Math.min(
    sorted.length - 1,
    Math.ceil(fraction * sorted.length) - 1
  );

  return Number(sorted[index].toFixed(2));

}

// ============================================================
// SEND ONE HTTP REQUEST
// ============================================================

function requestOnce(session, requestNumber) {

  return new Promise(resolve => {

    const startedAt = process.hrtime.bigint();

    const options = {

      hostname: HOST,
      port: PORT,
      path: '/',
      method: 'GET',

      agent: session.agent,

      timeout: REQUEST_TIMEOUT_MS,

      headers: {

        'X-Lab-Client-Label':
          session.label,

        'X-Lab-Request-Number':
          String(requestNumber),

        'X-Lab-Request-Id':
          `${session.label}-req-${requestNumber}`,

        'X-Lab-Session-Id':
          session.label,

        'Connection':
          'keep-alive'
      }
    };

    if (session.sourceIp) {
      options.localAddress = session.sourceIp;
    }

    stats.sent++;

    let finished = false;

    let actualSourceIp = 'PENDING';

    function finish(result) {

      if (finished) return;

      finished = true;

      const latencyMs =
        Number(
          process.hrtime.bigint() - startedAt
        ) / 1e6;

      const status = result.status ?? 'ERROR';

      const backend = result.backend || 'unknown';

      const sourceIp =
        actualSourceIp !== 'PENDING'
          ? actualSourceIp
          : session.sourceIp || 'UNKNOWN';

      stats.latencies.push(latencyMs);

      if (
        typeof status === 'number' &&
        status >= 200 &&
        status < 400
      ) {
        stats.successful++;
      } else {
        stats.failed++;
      }

      const statusKey = String(status);

      stats.statusCodes[statusKey] =
        (stats.statusCodes[statusKey] || 0) + 1;

      if (backend !== 'unknown') {
        stats.backends[backend] =
          (stats.backends[backend] || 0) + 1;
      }

      stats.sourceIpCounts[sourceIp] =
        (stats.sourceIpCounts[sourceIp] || 0) + 1;

      console.log(JSON.stringify({

        event: 'request_completed',

        timestamp: new Date().toISOString(),

        session: session.label,

        configuredSourceIP:
          session.sourceIp || 'OS-selected',

        actualTcpSourceIP:
          sourceIp,

        destination:
          `${HOST}:${PORT}`,

        requestNumber,

        requestId:
          `${session.label}-req-${requestNumber}`,

        backend,

        httpStatus:
          status,

        latencyMs:
          Number(latencyMs.toFixed(2))

      }));

      resolve();

    }

    const req = http.request(
      options,
      res => {

        let body = '';

        res.setEncoding('utf8');

        res.on('data', chunk => {
          body += chunk;
        });

        res.on('end', () => {

          let backend = 'unknown';

          try {

            const data = JSON.parse(body);

            backend =
              data.container ||
              data.backend ||
              data.appName ||
              'unknown';

          } catch {
            // Response is not JSON.
          }

          finish({

            status: res.statusCode,

            backend

          });

        });

      }
    );

    // Capture the actual local TCP address.
    req.on('socket', socket => {

      const captureAddress = () => {

        actualSourceIp =
          socket.localAddress || 'UNKNOWN';

      };

      if (socket.connecting) {

        socket.once('connect', captureAddress);

      } else {

        captureAddress();

      }

    });

    req.on('timeout', () => {

      req.destroy(
        new Error('Request timeout')
      );

    });

    req.on('error', error => {

      console.error(JSON.stringify({

        event: 'request_error',

        timestamp: new Date().toISOString(),

        session: session.label,

        configuredSourceIP:
          session.sourceIp || 'OS-selected',

        actualTcpSourceIP:
          actualSourceIp,

        requestNumber,

        error:
          error.message

      }));

      finish({

        status: 'ERROR'

      });

    });

    req.end();

  });

}


// ============================================================
// SIMULATE ONE REALISTIC USER SESSION
// ============================================================

async function simulateSession(session) {

  console.log(JSON.stringify({

    event: 'session_started',

    session: session.label,

    sourceIp:
      session.sourceIp || 'OS-selected',

    plannedRequests: session.requestCount

  }));

  try {

    for (
      let requestNumber = 1;
      requestNumber <= session.requestCount;
      requestNumber++
    ) {

      if (stopping) {
        break;
      }

      await requestOnce(
        session,
        requestNumber
      );

      session.completedRequests++;

      // Simulate human think time.

      if (
        requestNumber < session.requestCount &&
        !stopping
      ) {

        await sleep(
          randomInt(
            MIN_THINK_TIME_MS,
            MAX_THINK_TIME_MS
          )
        );

      }

    }

  } finally {

    stats.completedSessions++;

    console.log(JSON.stringify({

      event: 'session_finished',

      session: session.label,

      sourceIp:
        session.sourceIp || 'OS-selected',

      completedRequests:
        session.completedRequests,

      completedSessions:
        stats.completedSessions

    }));

  }

}

// ============================================================
// FINAL REPORT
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
    '\n========== REALISTIC USER SUMMARY ==========\n'
  );

  console.log(JSON.stringify({

    timestamp: new Date().toISOString(),

    configuredSessions:
      SESSION_COUNT,

    startedSessions:
      stats.startedSessions,

    completedSessions:
      stats.completedSessions,

    activeSessions:
      stats.activeSessions,

    distinctConfiguredSourceIPs:
      SOURCE_IPS.length,

    requestsSent:
      stats.sent,

    successfulRequests:
      stats.successful,

    failedRequests:
      stats.failed,

    statusCodes:
      stats.statusCodes,

    backendDistribution:
      stats.backends,

    requestsPerSourceIp:
      stats.sourceIpCounts,

    responseTimeMs: {

      average:
        average === null
          ? null
          : Number(average.toFixed(2)),

      min:
        values.length
          ? Number(Math.min(...values).toFixed(2))
          : null,

      max:
        values.length
          ? Number(Math.max(...values).toFixed(2))
          : null,

      p50:
        percentile(values, 0.50),

      p95:
        percentile(values, 0.95)

    }

  }, null, 2));

  console.log(
    '\n============================================\n'
  );

}

// ============================================================
// MAIN EXECUTION
// ============================================================

async function main() {

  console.log(
    '\nStarting realistic-user simulation...\n'
  );

  console.log({

    host: HOST,

    port: PORT,

    sessions: SESSION_COUNT,

    maxConcurrentSessions:
      MAX_CONCURRENCY,

    requestsPerSession:
      `${MIN_REQUESTS_PER_SESSION}-${MAX_REQUESTS_PER_SESSION}`,

    configuredSourceIPs:
      SOURCE_IPS.length,

    sourceIPMode:
      SOURCE_IPS.length
        ? 'TCP localAddress'
        : 'OS-selected',

    thinkTimeMs:
      `${MIN_THINK_TIME_MS}-${MAX_THINK_TIME_MS}`,

    arrivalDelayMs:
      `${MIN_ARRIVAL_DELAY_MS}-${MAX_ARRIVAL_DELAY_MS}`

  });

  if (!SOURCE_IPS.length) {

    console.warn(
      '\nWARNING: No distinct source IP pool supplied. ' +
      'The operating system will select the connection source IP. ' +
      'HAProxy may aggregate all sessions under one IP.\n'
    );

  }

  const running = new Set();

  try {

    while (
      nextSessionIndex < sessions.length &&
      !stopping
    ) {

      // Limit concurrent sessions.

      if (running.size >= MAX_CONCURRENCY) {

        await Promise.race(running);

        continue;

      }

      const session =
        sessions[nextSessionIndex++];

      stats.startedSessions++;

      stats.activeSessions++;

      let task;

      task = simulateSession(session)
        .catch(error => {

          console.error(
            `Session ${session.label} failed:`,
            error.message
          );

        })
        .finally(() => {

          stats.activeSessions--;

          running.delete(task);

        });

      running.add(task);

      // Random delay before starting another session.

      if (
        nextSessionIndex < sessions.length &&
        !stopping
      ) {

        await sleep(
          randomInt(
            MIN_ARRIVAL_DELAY_MS,
            MAX_ARRIVAL_DELAY_MS
          )
        );

      }

    }

    // Wait for active sessions to finish.

    await Promise.all(running);

  } finally {

    // Close all session-specific HTTP agents.

    for (const session of sessions) {

      session.agent.destroy();

    }

    report();

  }

}

// ============================================================
// GRACEFUL SHUTDOWN
// ============================================================

function handleShutdown(signal) {

  if (stopping) {
    return;
  }

  stopping = true;

  console.log(
    `\nReceived ${signal}. Stopping new sessions.`
  );

  console.log(
    'Currently active sessions will finish their current request.'
  );

}

process.on('SIGINT', () => {

  handleShutdown('SIGINT');

});

process.on('SIGTERM', () => {

  handleShutdown('SIGTERM');

});

// ============================================================
// START
// ============================================================

let nextSessionIndex = 0;

main().catch(error => {

  console.error(
    'Load generator failed:',
    error
  );

  process.exitCode = 1;

});
