// 'use strict';

// const http = require('node:http');

// const [
//   ,
//   ,
//   hostArg,
//   portArg,
//   sessionCountArg,
//   concurrencyArg
// ] = process.argv;

// const HOST = hostArg || '127.0.0.1';
// const PORT = Number.parseInt(portArg || '8080', 10);

// const SESSION_COUNT = Math.max(
//   1,
//   Math.min(10000, Number.parseInt(sessionCountArg || '30', 10))
// );

// const MAX_CONCURRENCY = Math.max(
//   1,
//   Math.min(1000, Number.parseInt(concurrencyArg || '5', 10))
// );

// // ============================================================
// // SOURCE IP GENERATION
// // ============================================================

// // Changed only the IP generation logic:
// // Old: 200:0:0:0::1, 200:0:0:0::2, ...
// // New: 200.0.0.1, 200.0.0.2, ...

// const SOURCE_IP_PREFIX = '200.0.0.';

// function generateSourceIps(count) {
//   return Array.from(
//     { length: count },
//     (_, index) => `${SOURCE_IP_PREFIX}${index + 1}`
//   );
// }

// const SOURCE_IPS = generateSourceIps(SESSION_COUNT);

// // ============================================================
// // WORKLOAD CONFIGURATION
// // ============================================================

// const MIN_REQUESTS_PER_SESSION = 1;
// const MAX_REQUESTS_PER_SESSION = 5;

// const MIN_THINK_TIME_MS = 1000;
// const MAX_THINK_TIME_MS = 3000;

// const MIN_ARRIVAL_DELAY_MS = 300;
// const MAX_ARRIVAL_DELAY_MS = 1000;

// const REQUEST_TIMEOUT_MS = 10000;

// // ============================================================
// // HTTP AGENT
// // ============================================================

// const agent = new http.Agent({
//   keepAlive: true,
//   maxSockets: MAX_CONCURRENCY,
//   maxFreeSockets: MAX_CONCURRENCY
// });

// // ============================================================
// // STATISTICS
// // ============================================================

// const stats = {
//   startedSessions: 0,
//   completedSessions: 0,
//   sent: 0,
//   successful: 0,
//   failed: 0,
//   statusCodes: {},
//   backends: {},
//   sourceIpCounts: {},
//   latencies: []
// };

// let stopping = false;
// let activeSessions = 0;
// let nextSessionId = 0;

// const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// function randomInt(min, max) {
//   return Math.floor(Math.random() * (max - min + 1)) + min;
// }

// // ============================================================
// // PERCENTILE CALCULATION
// // ============================================================

// function percentile(values, p) {
//   if (!values.length) {
//     return null;
//   }

//   const sorted = [...values].sort((a, b) => a - b);

//   const index = Math.min(
//     sorted.length - 1,
//     Math.ceil(p * sorted.length) - 1
//   );

//   return Number(sorted[index].toFixed(2));
// }

// // ============================================================
// // SEND ONE REQUEST
// // ============================================================

// function requestOnce(session, requestNumber) {
//   return new Promise(resolve => {
//     const startedAt = process.hrtime.bigint();

//     const options = {
//       hostname: HOST,
//       port: PORT,
//       path: '/',
//       method: 'GET',
//       agent,
//       timeout: REQUEST_TIMEOUT_MS,
//       localAddress: session.sourceIp,
//       headers: {
//         'X-Lab-Client-Label': session.label,
//         'X-Lab-Request-Number': String(requestNumber),
//         'X-Lab-Session-Id': session.label
//       }
//     };

//     stats.sent++;

//     let finished = false;

//     function finish(result) {
//       if (finished) {
//         return;
//       }

//       finished = true;

//       const latencyMs = Number(
//         process.hrtime.bigint() - startedAt
//       ) / 1e6;

//       const status = result.status ?? 'ERROR';
//       const backend = result.backend || 'unknown';

//       stats.latencies.push(latencyMs);

//       if (
//         typeof status === 'number' &&
//         status >= 200 &&
//         status < 400
//       ) {
//         stats.successful++;
//       } else {
//         stats.failed++;
//       }

//       const code = String(status);

//       stats.statusCodes[code] =
//         (stats.statusCodes[code] || 0) + 1;

//       if (backend !== 'unknown') {
//         stats.backends[backend] =
//           (stats.backends[backend] || 0) + 1;
//       }

//       stats.sourceIpCounts[session.sourceIp] =
//         (stats.sourceIpCounts[session.sourceIp] || 0) + 1;

//       console.log(JSON.stringify({
//         event: 'request_completed',
//         session: session.label,
//         sourceIp: session.sourceIp,
//         request: requestNumber,
//         status,
//         backend,
//         latencyMs: Number(latencyMs.toFixed(2))
//       }));

//       resolve();
//     }

//     const req = http.request(options, res => {
//       let body = '';

//       res.setEncoding('utf8');

//       res.on('data', chunk => {
//         body += chunk;
//       });

//       res.on('end', () => {
//         let backend = 'unknown';

//         try {
//           const data = JSON.parse(body);

//           backend =
//             data.container ||
//             data.backend ||
//             data.appName ||
//             'unknown';
//         } catch {
//           // Preserve unknown when the response is not JSON.
//         }

//         finish({
//           status: res.statusCode,
//           backend
//         });
//       });
//     });

//     req.on('timeout', () => {
//       req.destroy(new Error('request timeout'));
//     });

//     req.on('error', error => {
//       console.error(JSON.stringify({
//         event: 'request_error',
//         session: session.label,
//         sourceIp: session.sourceIp,
//         request: requestNumber,
//         error: error.message
//       }));

//       finish({
//         status: 'ERROR'
//       });
//     });

//     req.end();
//   });
// }

// // ============================================================
// // SIMULATE ONE REALISTIC USER SESSION
// // ============================================================

// async function simulateSession(session) {
//   console.log(JSON.stringify({
//     event: 'session_started',
//     session: session.label,
//     sourceIp: session.sourceIp,
//     plannedRequests: session.requestCount
//   }));

//   for (let i = 1; i <= session.requestCount; i++) {
//     if (stopping) {
//       break;
//     }

//     await requestOnce(session, i);

//     // Think time between sequential requests.
//     if (i < session.requestCount && !stopping) {
//       await sleep(
//         randomInt(
//           MIN_THINK_TIME_MS,
//           MAX_THINK_TIME_MS
//         )
//       );
//     }
//   }

//   stats.completedSessions++;

//   console.log(JSON.stringify({
//     event: 'session_finished',
//     session: session.label,
//     sourceIp: session.sourceIp,
//     completedSessions: stats.completedSessions
//   }));
// }

// // ============================================================
// // FINAL REPORT
// // ============================================================

// function report() {
//   const values = stats.latencies;

//   console.log('\n========== REALISTIC-USER SUMMARY ==========');

//   console.log(JSON.stringify({
//     timestamp: new Date().toISOString(),

//     configuredSessions: SESSION_COUNT,
//     startedSessions: stats.startedSessions,
//     completedSessions: stats.completedSessions,
//     activeSessions,

//     requestsSent: stats.sent,
//     successfulRequests: stats.successful,
//     failedRequests: stats.failed,

//     statusCodes: stats.statusCodes,
//     backendDistribution: stats.backends,
//     requestsPerSourceIp: stats.sourceIpCounts,

//     responseTimeMs: {
//       average: values.length
//         ? Number((
//             values.reduce((sum, value) => sum + value, 0) /
//             values.length
//           ).toFixed(2))
//         : null,

//       min: values.length
//         ? Number(Math.min(...values).toFixed(2))
//         : null,

//       max: values.length
//         ? Number(Math.max(...values).toFixed(2))
//         : null,

//       p50: percentile(values, 0.50),
//       p95: percentile(values, 0.95)
//     }
//   }, null, 2));

//   console.log('============================================\n');
// }

// // ============================================================
// // MAIN
// // ============================================================

// async function main() {
//   console.log('Starting realistic-user simulation');

//   console.log({
//     host: HOST,
//     port: PORT,
//     sessions: SESSION_COUNT,
//     maxConcurrentSessions: MAX_CONCURRENCY,
//     requestsPerSession:
//       `${MIN_REQUESTS_PER_SESSION}-${MAX_REQUESTS_PER_SESSION}`,
//     sourceIpPrefix: SOURCE_IP_PREFIX,
//     generatedSourceIpCount: SOURCE_IPS.length,
//     thinkTimeMs:
//       `${MIN_THINK_TIME_MS}-${MAX_THINK_TIME_MS}`
//   });

//   console.log('\nGenerated source IP addresses:');

//   for (const ip of SOURCE_IPS) {
//     console.log(ip);
//   }

//   console.log(
//     '\nWARNING: These IPs must be configured on the ' +
//     'generator network interface before they can be used.\n'
//   );

//   const running = new Set();

//   while (nextSessionId < SESSION_COUNT && !stopping) {
//     if (running.size >= MAX_CONCURRENCY) {
//       await Promise.race(running);
//       continue;
//     }

//     const id = ++nextSessionId;

//     const session = {
//       label: `session-${String(id).padStart(3, '0')}`,
//       sourceIp: SOURCE_IPS[id - 1],
//       requestCount: randomInt(
//         MIN_REQUESTS_PER_SESSION,
//         MAX_REQUESTS_PER_SESSION
//       )
//     };

//     stats.startedSessions++;
//     activeSessions++;

//     let task;

//     task = simulateSession(session)
//       .catch(error => {
//         console.error(
//           `Session ${session.label} failed:`,
//           error.message
//         );
//       })
//       .finally(() => {
//         activeSessions--;
//         running.delete(task);
//       });

//     running.add(task);

//     await sleep(
//       randomInt(
//         MIN_ARRIVAL_DELAY_MS,
//         MAX_ARRIVAL_DELAY_MS
//       )
//     );
//   }

//   await Promise.all(running);

//   agent.destroy();

//   report();
// }

// // ============================================================
// // GRACEFUL SHUTDOWN
// // ============================================================

// process.on('SIGINT', () => {
//   if (stopping) {
//     return;
//   }

//   stopping = true;

//   console.log(
//     '\nStopping new sessions; active sessions will finish.'
//   );
// });

// process.on('SIGTERM', () => {
//   if (stopping) {
//     return;
//   }

//   stopping = true;
// });

// main().catch(error => {
//   console.error(error);
//   agent.destroy();
//   process.exitCode = 1;
// });

'use strict';

const http = require('node:http');
const { assignSourceIps } = require('./source-ips');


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
const HOST_RUNNER_XFF = ['127.0.0.1', 'localhost', '::1'].includes(HOST);

const SESSION_COUNT = Math.max(
  1,
  Math.min(254, Number.parseInt(sessionCountArg || '30', 10))
);

const MAX_CONCURRENCY = Math.max(
  1,
  Number.parseInt(concurrencyArg || '5', 10)
);

// These must be real local IP addresses configured on the
// generator's network interface or container.
const SOURCE_IPS = sourceIpsArg === 'source-ips'
  ? []
  : sourceIpsArg
    ? [...new Set(
      sourceIpsArg.split(',').map(ip => ip.trim()).filter(Boolean)
    )]
    : [];

if (sourceIpsArg === 'source-ips' && HOST !== 'haproxy') {
  console.error('source-ips mode must run inside the Compose test container and target haproxy.');
  process.exit(2);
}
if (sourceIpsArg === 'source-ips') {
  SOURCE_IPS.push(...assignSourceIps(SESSION_COUNT, HOST));
}

const MIN_REQUESTS_PER_IP = 1;
const MAX_REQUESTS_PER_IP = 5;

const MIN_THINK_TIME_MS = 1000;
const MAX_THINK_TIME_MS = 3000;

const MIN_ARRIVAL_DELAY_MS = 300;
const MAX_ARRIVAL_DELAY_MS = 1000;

const REQUEST_TIMEOUT_MS = 10000;

const agent = new http.Agent({
  keepAlive: true,
  maxSockets: MAX_CONCURRENCY,
  maxFreeSockets: MAX_CONCURRENCY
});

const stats = {
  startedSessions: 0,
  completedSessions: 0,
  sent: 0,
  successful: 0,
  failed: 0,
  statusCodes: {},
  backends: {},
  sourceIpCounts: {},
  latencies: []
};

let stopping = false;
let activeSessions = 0;
let nextSessionId = 0;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function percentile(values, p) {
  if (!values.length) return null;

  const sorted = [...values].sort((a, b) => a - b);

  const index = Math.min(
    sorted.length - 1,
    Math.ceil(p * sorted.length) - 1
  );

  return Number(sorted[index].toFixed(2));
}

function requestOnce(session, requestNumber) {
  return new Promise(resolve => {
    const startedAt = process.hrtime.bigint();

    const options = {
      hostname: HOST,
      port: PORT,
      path: '/',
      method: 'GET',
      agent,
      timeout: REQUEST_TIMEOUT_MS,
      headers: {
        ...(session.forwardedIp
          ? { 'X-Forwarded-For': session.forwardedIp }
          : {}),
        'X-Lab-Client-Label': session.label,
        'X-Lab-Request-Number': String(requestNumber),
        'X-Lab-Session-Id': session.label
      }
    };

    if (session.sourceIp) {
      options.localAddress = session.sourceIp;
    }

    stats.sent++;

    let finished = false;

    function finish(result) {
      if (finished) return;
      finished = true;

      const latencyMs = Number(
        process.hrtime.bigint() - startedAt
      ) / 1e6;

      const record = {
        session: session.label,
        sourceIp: session.forwardedIp || session.sourceIp || 'OS-selected',
        request: requestNumber,
        status: result.status ?? 'ERROR',
        backend: result.backend || 'unknown',
        latencyMs: Number(latencyMs.toFixed(2))
      };

      stats.latencies.push(latencyMs);

      if (result.status >= 200 && result.status < 400) {
        stats.successful++;
      } else {
        stats.failed++;
      }

      const code = String(result.status ?? 'ERROR');

      stats.statusCodes[code] =
        (stats.statusCodes[code] || 0) + 1;

      if (result.backend && result.backend !== 'unknown') {
        stats.backends[result.backend] =
          (stats.backends[result.backend] || 0) + 1;
      }

      const ipKey = session.forwardedIp || session.sourceIp || 'OS-selected';

      stats.sourceIpCounts[ipKey] =
        (stats.sourceIpCounts[ipKey] || 0) + 1;

      console.log(JSON.stringify({
        event: 'request_completed',
        session: session.label,
        sourceIp: ipKey,
        request: requestNumber,
        status: record.status,
        backend: record.backend,
        latencyMs: record.latencyMs
      }));

      resolve();
    }

    const req = http.request(options, res => {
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
          // Keep backend as unknown if response is not JSON.
        }

        finish({
          status: res.statusCode,
          backend
        });
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error('request timeout'));
    });

    req.on('error', error => {
      console.error(JSON.stringify({
        event: 'request_error',
        session: session.label,
        sourceIp: session.forwardedIp || session.sourceIp || 'OS-selected',
        request: requestNumber,
        error: error.message
      }));

      finish({ status: 'ERROR' });
    });

    req.end();
  });
}

async function simulateSession(session) {
  console.log(JSON.stringify({
    event: 'session_started',
    session: session.label,
    sourceIp: session.forwardedIp || session.sourceIp || 'OS-selected',
    plannedRequests: session.requestCount
  }));

  for (let i = 1; i <= session.requestCount; i++) {
    if (stopping) break;

    await requestOnce(session, i);

    if (i < session.requestCount && !stopping) {
      await sleep(
        randomInt(MIN_THINK_TIME_MS, MAX_THINK_TIME_MS)
      );
    }
  }

  stats.completedSessions++;

  console.log(JSON.stringify({
    event: 'session_finished',
    session: session.label,
    sourceIp: session.forwardedIp || session.sourceIp || 'OS-selected',
    completedSessions: stats.completedSessions
  }));
}

function report() {
  const values = stats.latencies;

  console.log('\n========== REALISTIC-USER SUMMARY ==========');

  console.log(JSON.stringify({
    timestamp: new Date().toISOString(),
    configuredSessions: SESSION_COUNT,
    startedSessions: stats.startedSessions,
    completedSessions: stats.completedSessions,
    activeSessions,
    requestsSent: stats.sent,
    successfulRequests: stats.successful,
    failedRequests: stats.failed,
    statusCodes: stats.statusCodes,
    backendDistribution: stats.backends,
    requestsPerSourceIp: stats.sourceIpCounts,
    responseTimeMs: {
      average: values.length
        ? Number((
            values.reduce((sum, value) => sum + value, 0) /
            values.length
          ).toFixed(2))
        : null,
      p50: percentile(values, 0.50),
      p95: percentile(values, 0.95),
      max: values.length
        ? Number(Math.max(...values).toFixed(2))
        : null
    }
  }, null, 2));

  console.log('============================================\n');
}

async function main() {
  if (SOURCE_IPS.length === 0 && !HOST_RUNNER_XFF) {
    console.warn(
      'WARNING: No source IP pool supplied. ' +
      'The OS will select the local source address; ' +
      'distinct source IPs are not guaranteed.'
    );
  }

  console.log('Starting simulated-user session run');

  console.log({
    host: HOST,
    port: PORT,
    sessions: SESSION_COUNT,
    maxConcurrentSessions: MAX_CONCURRENCY,
    requestsPerSession: `${MIN_REQUESTS_PER_IP}-${MAX_REQUESTS_PER_IP}`,
    configuredSourceIps: SOURCE_IPS,
    generatedXffRange: HOST_RUNNER_XFF
      ? `200.0.0.1-200.0.0.${SESSION_COUNT}`
      : 'disabled',
    sourceIpStart: process.env.LAB_SOURCE_IP_START || 'not assigned',
    thinkTimeMs: `${MIN_THINK_TIME_MS}-${MAX_THINK_TIME_MS}`
  });

  const running = new Set();

  while (nextSessionId < SESSION_COUNT && !stopping) {
    if (running.size >= MAX_CONCURRENCY) {
      await Promise.race(running);
      continue;
    }

    const id = ++nextSessionId;

    const session = {
      label: `session-${String(id).padStart(3, '0')}`,
      // Give each generated session its own source address when a pool is
      // configured; only reuse an address if there are more sessions than IPs.
      sourceIp: SOURCE_IPS.length
        ? SOURCE_IPS[(id - 1) % SOURCE_IPS.length]
        : undefined,
      // Host runs send a virtual client IP in XFF. Each session gets a unique
      // address from 200.0.0.1 upward, separate from tf1.js's range.
      forwardedIp: HOST_RUNNER_XFF ? `200.0.0.${id}` : undefined,
      requestCount: randomInt(
        MIN_REQUESTS_PER_IP,
        MAX_REQUESTS_PER_IP
      )
    };

    stats.startedSessions++;
    activeSessions++;

    let task;

    task = simulateSession(session)
      .catch(error => {
        console.error(
          `Session ${session.label} failed:`,
          error.message
        );
      })
      .finally(() => {
        activeSessions--;
        running.delete(task);
      });

    running.add(task);

    await sleep(
      randomInt(MIN_ARRIVAL_DELAY_MS, MAX_ARRIVAL_DELAY_MS)
    );
  }

  await Promise.all(running);

  agent.destroy();
  report();
}

process.on('SIGINT', () => {
  if (stopping) return;

  stopping = true;

  console.log(
    '\nStopping new sessions; active sessions will finish.'
  );
});

process.on('SIGTERM', () => {
  if (stopping) return;

  stopping = true;
});

main().catch(error => {
  console.error(error);
  agent.destroy();
  process.exitCode = 1;
});
