'use strict';

const http = require('http');

const APP_NAME = process.env.APP_NAME || 'unknown';
const APP_ROLE = process.env.APP_ROLE || 'unspecified';
const PORT = Number.parseInt(process.env.PORT || '3000', 10) || 3000;

const DEFAULT_WORK_MS = 200;
const MAX_WORK_MS = Math.min(
  Math.max(Number.parseInt(process.env.MAX_WORK_MS || '500', 10) || 500, 1),
  1000
);

const ROUND = (v, digits) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

/**
 * Performs a bounded CPU workload.
 *
 * This deliberately blocks the Node.js event loop while working.
 * Keep the maximum bounded for controlled local experiments.
 */
function burnCpu(ms) {
  if (ms <= 0) return 0;

  const deadline = process.hrtime.bigint() + BigInt(ms) * 1_000_000n;
  let sink = 1;

  while (process.hrtime.bigint() < deadline) {
    sink = (Math.imul(sink, 1103515245) + 12345) & 0x7fffffff;
  }

  return sink;
}

function handleRequest(req, res) {
  const startedNanos = process.hrtime.bigint();
  const url = new URL(req.url, 'http://localhost');

  let workMs = 0;

  if (url.pathname === '/health') {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');

    return res.end(JSON.stringify({
      status: 'UP',
      container: APP_NAME,
      timestamp: new Date().toISOString()
    }));
  }

  if (url.pathname === '/work') {
    const raw = Number.parseInt(
      url.searchParams.get('ms') ?? String(DEFAULT_WORK_MS),
      10
    );

    workMs = Number.isNaN(raw)
      ? DEFAULT_WORK_MS
      : Math.min(Math.max(raw, 0), MAX_WORK_MS);

    burnCpu(workMs);
  }

  const processingMs = ROUND(
    Number(process.hrtime.bigint() - startedNanos) / 1e6,
    3
  );

  const payload = {
    container: APP_NAME,
    role: APP_ROLE,
    path: url.pathname,
    timestamp: new Date().toISOString(),
    processingMs
  };

  if (url.pathname === '/work') {
    payload.workMs = workMs;
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));

  console.log(JSON.stringify({
    container: APP_NAME,
    method: req.method,
    path: url.pathname,
    workMs,
    processingMs,
    timestamp: payload.timestamp
  }));
}

const server = http.createServer(handleRequest);

server.listen(PORT, '0.0.0.0', () => {
  console.log(JSON.stringify({
    event: 'listening',
    container: APP_NAME,
    role: APP_ROLE,
    port: PORT,
    defaultWorkMs: DEFAULT_WORK_MS,
    maxWorkMs: MAX_WORK_MS
  }));
});

function shutdown(signal) {
  console.log(JSON.stringify({
    event: 'shutdown',
    signal,
    container: APP_NAME
  }));

  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// 'use strict';

// const http = require('node:http');
// const { assignSourceIps } = require('./source-ips');

// const [
//   ,
//   ,
//   hostArg,
//   portArg,
//   userCountArg,
//   concurrencyArg,
//   sourceIpsArg
// ] = process.argv;

// const HOST = hostArg || '127.0.0.1';
// const PORT = Number.parseInt(portArg || '8080', 10);
// const USER_COUNT = Math.max(1, Number.parseInt(userCountArg || '30', 10));
// const MAX_CONCURRENCY = Math.max(
//   1,
//   Number.parseInt(concurrencyArg || '5', 10)
// );

// // Supply actual IP addresses assigned to the generator's network interface.
// // Example: "172.20.0.201,172.20.0.202"
// const SOURCE_IPS_REQUESTED = sourceIpsArg === 'source-ips';
// if (SOURCE_IPS_REQUESTED && HOST !== 'haproxy') {
//   console.error('source-ips mode must run inside the Compose test container and target haproxy.');
//   process.exit(2);
// }
// const SOURCE_IPS = SOURCE_IPS_REQUESTED
//   ? assignSourceIps(USER_COUNT, HOST)
//   : sourceIpsArg
//     ? sourceIpsArg.split(',').map(ip => ip.trim()).filter(Boolean)
//     : [];

// const MIN_REQUESTS_PER_USER = 5;
// const MAX_REQUESTS_PER_USER = 6;

// // Simulated browsing pauses.
// const MIN_THINK_TIME_MS = 1000;
// const MAX_THINK_TIME_MS = 4000;

// // Spread user arrivals over time.
// const MIN_ARRIVAL_DELAY_MS = 300;
// const MAX_ARRIVAL_DELAY_MS = 1500;

// const REQUEST_TIMEOUT_MS = 10000;

// const agent = new http.Agent({
//   keepAlive: true,
//   maxSockets: MAX_CONCURRENCY,
//   maxFreeSockets: MAX_CONCURRENCY
// });

// const stats = {
//   started: 0,
//   completedUsers: 0,
//   sent: 0,
//   successful: 0,
//   failed: 0,
//   statusCodes: {},
//   backends: {},
//   latencies: []
// };

// let stopping = false;
// let activeUsers = 0;
// let nextUserId = 0;

// const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// function randomInt(min, max) {
//   return Math.floor(Math.random() * (max - min + 1)) + min;
// }

// function requestOnce(user, requestNumber) {
//   return new Promise(resolve => {
//     const startedAt = process.hrtime.bigint();

//     const options = {
//       hostname: HOST,
//       port: PORT,
//       path: '/',
//       method: 'GET',
//       agent,
//       timeout: REQUEST_TIMEOUT_MS,
//       headers: {
//         'X-Lab-Client-Label': user.label,
//         'X-Lab-Request-Number': String(requestNumber),
//         'X-Lab-Request-Id': `${user.label}-req-${requestNumber}`
//       }
//     };

//     // Bind to an actual local IP if the caller supplied one.
//     if (user.sourceIp) {
//       options.localAddress = user.sourceIp;
//     }

//     stats.sent++;

//     let finished = false;

//     function finish(result) {
//       if (finished) return;
//       finished = true;

//       const elapsedMs = Number(
//         process.hrtime.bigint() - startedAt
//       ) / 1e6;

//       const record = {
//         user: user.label,
//         sourceIp: user.sourceIp || 'default',
//         request: requestNumber,
//         status: result.status ?? 'ERROR',
//         backend: result.backend || 'unknown',
//         latencyMs: Number(elapsedMs.toFixed(2))
//       };

//       stats.latencies.push(elapsedMs);

//       if (result.status >= 200 && result.status < 400) {
//         stats.successful++;
//       } else {
//         stats.failed++;
//       }

//       const code = String(result.status ?? 'ERROR');
//       stats.statusCodes[code] = (stats.statusCodes[code] || 0) + 1;

//       if (result.backend) {
//         stats.backends[result.backend] =
//           (stats.backends[result.backend] || 0) + 1;
//       }

//       console.log(JSON.stringify(record));
//       resolve();
//     }

//     const req = http.request(options, res => {
//       let body = '';

//       res.on('data', chunk => {
//         body += chunk;
//       });

//       res.on('end', () => {
//         let backend = 'unknown';

//         try {
//           backend = JSON.parse(body).container || 'unknown';
//         } catch {
//           // Response body wasn't JSON.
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

//     req.on('error', () => {
//       finish({ status: 'ERROR' });
//     });

//     req.end();
//   });
// }

// async function simulateUser(user) {
//   const requestCount = randomInt(
//     MIN_REQUESTS_PER_USER,
//     MAX_REQUESTS_PER_USER
//   );

//   console.log(JSON.stringify({
//     event: 'user_started',
//     user: user.label,
//     sourceIp: user.sourceIp || 'default',
//     plannedRequests: requestCount
//   }));

//   for (let i = 1; i <= requestCount; i++) {
//     if (stopping) break;

//     await requestOnce(user, i);

//     // A real user typically waits between page requests.
//     if (i < requestCount && !stopping) {
//       await sleep(randomInt(
//         MIN_THINK_TIME_MS,
//         MAX_THINK_TIME_MS
//       ));
//     }
//   }

//   stats.completedUsers++;

//   console.log(JSON.stringify({
//     event: 'user_finished',
//     user: user.label,
//     completedUsers: stats.completedUsers
//   }));
// }

// function percentile(values, p) {
//   if (!values.length) return null;

//   const sorted = [...values].sort((a, b) => a - b);
//   const index = Math.min(
//     sorted.length - 1,
//     Math.ceil(p * sorted.length) - 1
//   );

//   return Number(sorted[index].toFixed(2));
// }

// function report() {
//   const values = stats.latencies;

//   console.log('\n========== LOAD TEST SUMMARY ==========');
//   console.log(JSON.stringify({
//     timestamp: new Date().toISOString(),
//     configuredUsers: USER_COUNT,
//     startedUsers: stats.started,
//     completedUsers: stats.completedUsers,
//     activeUsers,
//     requestsSent: stats.sent,
//     successfulRequests: stats.successful,
//     failedRequests: stats.failed,
//     statusCodes: stats.statusCodes,
//     backendDistribution: stats.backends,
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
//   console.log('=======================================\n');
// }

// async function main() {
//   console.log('Starting realistic-user simulation');
//   console.log({
//     host: HOST,
//     port: PORT,
//     users: USER_COUNT,
//     maxConcurrentUsers: MAX_CONCURRENCY,
//     requestsPerUser: `${MIN_REQUESTS_PER_USER}-${MAX_REQUESTS_PER_USER}`,
//     sourceIpCount: SOURCE_IPS.length || 1,
//     thinkTimeMs: `${MIN_THINK_TIME_MS}-${MAX_THINK_TIME_MS}`
//   });

//   const running = new Set();

//   while (nextUserId < USER_COUNT && !stopping) {
//     if (running.size >= MAX_CONCURRENCY) {
//       await Promise.race(running);
//       continue;
//     }

//     const id = ++nextUserId;

//     const user = {
//       label: `user-${String(id).padStart(3, '0')}`,
//       sourceIp: SOURCE_IPS.length
//         ? SOURCE_IPS[(id - 1) % SOURCE_IPS.length]
//         : undefined
//     };

//     stats.started++;
//     activeUsers++;

//     let task;

//     task = simulateUser(user)
//       .catch(error => {
//         console.error(`User ${user.label} failed:`, error.message);
//       })
//       .finally(() => {
//         activeUsers--;
//         running.delete(task);
//       });

//     running.add(task);

//     await sleep(randomInt(
//       MIN_ARRIVAL_DELAY_MS,
//       MAX_ARRIVAL_DELAY_MS
//     ));
//   }

//   await Promise.all(running);

//   agent.destroy();
//   report();
// }

// process.on('SIGINT', () => {
//   if (stopping) return;
//   stopping = true;
//   console.log('\nStopping new user arrivals; waiting for active users.');
// });

// main().catch(error => {
//   console.error(error);
//   agent.destroy();
//   process.exitCode = 1;
// });
