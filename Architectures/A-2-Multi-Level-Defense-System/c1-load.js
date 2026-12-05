#!/usr/bin/env node

// Bounded load probe for the local A-2 multi-level defense stack.
//
// Features:
// - Rotates through simulated client IPs.
// - Sends 40 requests per IP by default.
// - Maximum concurrency of 5 requests.
// - Uses X-Forwarded-For to simulate client IPs.
// - Supports an optional high-rate routing test.
// - Collects HTTP status codes, network errors, and latency statistics.
// - Refuses remote targets unless explicitly authorized.
//
// IMPORTANT:
// This script simulates client IPs through HTTP headers.
// It does not change the actual network source IP.

const crypto = require('node:crypto');

const base = new URL(
  process.env.BASE_URL || 'http://localhost:18080'
);

// --------------------------------------------------
// Safety check
// --------------------------------------------------

const localHosts = [
  'localhost',
  '127.0.0.1',
  '::1',
  '[::1]'
];

if (
  !localHosts.includes(base.hostname) &&
  process.env.ALLOW_REMOTE !== '1'
) {
  console.error(
    'Refusing non-local target. Set ALLOW_REMOTE=1 only for a system you own and are authorized to test.'
  );

  process.exit(2);
}

// --------------------------------------------------
// Configuration
// --------------------------------------------------

const COUNT_PER_IP = Number(
  process.env.COUNT_PER_IP || 40
);

const CONCURRENCY = Number(
  process.env.CONCURRENCY || 5
);

const PAUSE_BETWEEN_IPS_MS = Number(
  process.env.PAUSE_MS || 1000
);

// Set HIGH_RATE_TEST=1 to send more requests per IP.
// Keep this test restricted to your local development stack.
const HIGH_RATE_TEST =
  process.env.HIGH_RATE_TEST === '1';

const HIGH_RATE_COUNT = Number(
  process.env.HIGH_RATE_COUNT || 120
);

// Reserved documentation IP addresses for simulated clients.
const TEST_IPS = [
  '192.0.2.10',
  '192.0.2.11',
  '192.0.2.12',
  '192.0.2.13',
  '192.0.2.14',
  '192.0.2.15',
  '192.0.2.16',
  '192.0.2.17',
  '192.0.2.18',
  '192.0.2.19',
  '192.0.2.20',
  '192.0.2.21',
  '192.0.2.22',
  '192.0.2.23',
  '192.0.2.24',
  '192.0.2.25',
   '192.0.2.26',
  '192.0.2.27',
  '192.0.2.28',
  '192.0.2.29',
  '192.0.2.30',
  '192.0.2.31',
  '192.0.2.32',
  '192.0.2.33',
  '192.0.2.34',
  '192.0.2.35',
  '192.0.2.36',
  '192.0.2.37',
  '192.0.2.38',
  '192.0.2.39',
  '192.0.2.40',
  '192.0.2.41',
  '192.0.2.42',
  '192.0.2.43',
  '192.0.2.44',
  '192.0.2.45',
  '192.0.2.46',
  '192.0.2.47',
  '192.0.2.48',
  '192.0.2.49',
  '192.0.2.50',
  '192.0.2.51',
  '192.0.2.52',
  '192.0.2.53',
  '192.0.2.54',
  '192.0.2.55',
  '192.0.2.56',
  '192.0.2.57',
  '192.0.2.58',
  '192.0.2.59',
  '192.0.2.60',
];

const REQUEST_COUNT = HIGH_RATE_TEST
  ? HIGH_RATE_COUNT
  : COUNT_PER_IP;

// --------------------------------------------------
// Validation
// --------------------------------------------------

if (
  !Number.isInteger(COUNT_PER_IP) ||
  COUNT_PER_IP < 1 ||
  !Number.isInteger(CONCURRENCY) ||
  CONCURRENCY < 1 ||
  !Number.isInteger(HIGH_RATE_COUNT) ||
  HIGH_RATE_COUNT < 1
) {
  console.error(
    'COUNT_PER_IP, CONCURRENCY, and HIGH_RATE_COUNT must be positive integers.'
  );

  process.exit(2);
}

if (
  HIGH_RATE_TEST &&
  !localHosts.includes(base.hostname)
) {
  console.error(
    'High-rate testing is restricted to a local target.'
  );

  process.exit(2);
}

// --------------------------------------------------
// Statistics
// --------------------------------------------------

const stats = new Map();

function getRecord(key) {
  if (!stats.has(key)) {
    stats.set(key, {
      statuses: {},
      times: [],
      errors: 0
    });
  }

  return stats.get(key);
}

// --------------------------------------------------
// HTTP request helper
// --------------------------------------------------

async function request(
  method,
  path,
  options = {}
) {
  const {
    body,
    token,
    clientIp
  } = options;

  const headers = {
    accept: 'application/json'
  };

  if (body !== undefined) {
    headers['content-type'] = 'application/json';
  }

  if (token) {
    headers.authorization = `Bearer ${token}`;
  }

  if (clientIp) {
    // Used by the local simulated_clients HAProxy frontend.
    headers['X-Forwarded-For'] = clientIp;
  }

  const start = performance.now();

  const key = `${method} ${path}`;
  const record = getRecord(key);

  try {
    const response = await fetch(
      new URL(path, base),
      {
        method,
        headers,
        body:
          body !== undefined
            ? JSON.stringify(body)
            : undefined,
        signal: AbortSignal.timeout(15000)
      }
    );

    const elapsed = performance.now() - start;

    record.statuses[response.status] =
      (record.statuses[response.status] || 0) + 1;

    record.times.push(elapsed);

    // Consume the response body.
    const text = await response.text();

    let data = {};

    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = {};
    }

    return {
      response,
      data,
      elapsed
    };
  } catch (error) {
    record.errors++;

    return {
      error,
      elapsed: performance.now() - start
    };
  }
}

// --------------------------------------------------
// Run a bounded batch for one simulated IP
// --------------------------------------------------

async function runIpBatch(clientIp) {
  console.log('\n--------------------------------------');
  console.log(`Simulated client IP: ${clientIp}`);
  console.log(`Requests: ${REQUEST_COUNT}`);
  console.log(`Concurrency: ${CONCURRENCY}`);
  console.log('--------------------------------------');

  let cursor = 0;
  let completed = 0;

  const workers = Array.from(
    {
      length: Math.min(CONCURRENCY, REQUEST_COUNT)
    },
    async () => {
      while (true) {
        const index = cursor++;

        if (index >= REQUEST_COUNT) {
          break;
        }

        const result = await request(
          'GET',
          '/api/health',
          {
            clientIp
          }
        );

        completed++;

        const status = result.response
          ? `HTTP ${result.response.status}`
          : `NETWORK ERROR: ${result.error.message}`;

        console.log(
          `[${completed}/${REQUEST_COUNT}] ` +
          `IP=${clientIp} ${status}`
        );
      }
    }
  );

  await Promise.all(workers);

  console.log(
    `Finished ${REQUEST_COUNT} requests for ${clientIp}`
  );
}

// --------------------------------------------------
// Rotate through simulated IP addresses
// --------------------------------------------------

async function runIpRotation() {
  console.log('\nStarting simulated client rotation...');

  for (let i = 0; i < TEST_IPS.length; i++) {
    const clientIp = TEST_IPS[i];

    await runIpBatch(clientIp);

    if (i < TEST_IPS.length - 1) {
      console.log(
        `Waiting ${PAUSE_BETWEEN_IPS_MS}ms before next IP...`
      );

      await new Promise(resolve =>
        setTimeout(resolve, PAUSE_BETWEEN_IPS_MS)
      );
    }
  }
}

// --------------------------------------------------
// Print statistics
// --------------------------------------------------

function percentile(sortedValues, percentile) {
  if (sortedValues.length === 0) {
    return null;
  }

  const index = Math.ceil(
    percentile * sortedValues.length
  ) - 1;

  return sortedValues[
    Math.max(0, Math.min(index, sortedValues.length - 1))
  ];
}

function printStats() {
  console.log('\n======================================');
  console.log(' Results');
  console.log('======================================');

  for (const [route, record] of stats) {
    const times = [...record.times].sort(
      (a, b) => a - b
    );

    const p50 = percentile(times, 0.50);
    const p95 = percentile(times, 0.95);
    const p99 = percentile(times, 0.99);

    const format = value =>
      value === null ? 'n/a' : `${value.toFixed(1)}ms`;

    console.log(`\n${route}`);

    console.log(
      `  Requests completed: ${times.length}`
    );

    console.log(
      `  HTTP statuses: ${JSON.stringify(record.statuses)}`
    );

    console.log(
      `  Network errors: ${record.errors}`
    );

    console.log(
      `  p50 latency: ${format(p50)}`
    );

    console.log(
      `  p95 latency: ${format(p95)}`
    );

    console.log(
      `  p99 latency: ${format(p99)}`
    );
  }
}

// --------------------------------------------------
// Main
// --------------------------------------------------

async function main() {
  console.log('======================================');
  console.log(' A-2 Bounded Load Probe');
  console.log('======================================');

  console.log(`Target: ${base.origin}`);
  console.log(`Simulated IPs: ${TEST_IPS.length}`);
  console.log(`Requests per IP: ${REQUEST_COUNT}`);
  console.log(`Maximum concurrency: ${CONCURRENCY}`);

  console.log(
    `Total requests: ${TEST_IPS.length * REQUEST_COUNT}`
  );

  console.log(
    `Mode: ${HIGH_RATE_TEST ? 'HIGH-RATE TEST' : 'NORMAL TEST'}`
  );

  // Verify that the application is reachable through HAProxy.
  console.log('\nChecking application health...');

  const health = await request(
    'GET',
    '/api/health'
  );

  if (
    health.error ||
    health.response.status !== 200
  ) {
    throw new Error(
      `A-2 health check failed at ${base.origin}. ` +
      'Verify that HAProxy and the application are running.'
    );
  }

  console.log('Application health check passed.');

  // Run the IP rotation test.
  await runIpRotation();

  // Print results.
  printStats();

  console.log('\n======================================');
  console.log(' Monitoring');
  console.log('======================================');

  console.log('HAProxy stats: http://localhost:9999/stats');
  console.log('Container resources: docker stats');

  console.log('\nProbe completed.');
}

while (true) {  
main().catch(error => {
  console.error(`\nProbe failed: ${error.message}`);
  process.exitCode = 1;
});
}



// #!/usr/bin/env node
// // Bounded load probe for the local A-2 multi-level defense stack.
// // Sends 40 requests per source IP, with a maximum concurrency of 5.

// const base = new URL(process.env.BASE_URL || 'http://localhost:8080');

// if (
//   !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) &&
//   process.env.ALLOW_REMOTE !== '1'
// ) {
//   console.error(
//     'Refusing non-local target. Set ALLOW_REMOTE=1 only for a system you own and are authorized to test.'
//   );
//   process.exit(2);
// }

// const COUNT = 40;
// const CONCURRENCY = 5;

// const stats = new Map();

// async function request(method, path, options = {}) {
//   const { body, token } = options;
//   const headers = { accept: 'application/json' };

//   if (body) headers['content-type'] = 'application/json';
//   if (token) headers.authorization = `Bearer ${token}`;

//   const start = performance.now();
//   const key = `${method} ${path}`;

//   try {
//     const response = await fetch(new URL(path, base), {
//       method,
//       headers,
//       body: body ? JSON.stringify(body) : undefined
//     });

//     const record = stats.get(key) || {
//       statuses: {},
//       times: [],
//       errors: 0
//     };

//     record.statuses[response.status] =
//       (record.statuses[response.status] || 0) + 1;

//     record.times.push(performance.now() - start);
//     stats.set(key, record);

//     return {
//       response,
//       data: await response.json().catch(() => ({}))
//     };
//   } catch (error) {
//     const record = stats.get(key) || {
//       statuses: {},
//       times: [],
//       errors: 0
//     };

//     record.errors++;
//     stats.set(key, record);

//     return { error };
//   }
// }

// async function runBatch(method, path, options = {}) {
//   console.log(`\nTesting ${method} ${path}`);
//   console.log(`Requests: ${COUNT} | Concurrency: ${CONCURRENCY}`);

//   let completed = 0;
//   let cursor = 0;

//   const workers = Array.from(
//     { length: CONCURRENCY },
//     async () => {
//       while (true) {
//         const index = cursor++;

//         if (index >= COUNT) break;

//         await request(method, path, options);

//         completed++;

//         console.log(
//           `[${completed}/${COUNT}] ${method} ${path}`
//         );
//       }
//     }
//   );

//   await Promise.all(workers);
// }

// async function main() {
//   console.log('======================================');
//   console.log(' A-2 Bounded Load Probe');
//   console.log('======================================');
//   console.log(`Target: ${base.origin}`);
//   console.log(`Requests per route: ${COUNT}`);
//   console.log(`Maximum concurrency: ${CONCURRENCY}`);

//   // Verify the backend is healthy.
//   const health = await request('GET', '/api/health');

//   if (health.error || health.response.status !== 200) {
//     throw new Error(
//       `A-2 is not healthy at ${base.origin}. Start the stack and retry.`
//     );
//   }

//   // Authenticate using supplied credentials or create a test account.
//   let email = process.env.TEST_EMAIL;
//   let password = process.env.TEST_PASSWORD;
//   let token;

//   if (email && password) {
//     const login = await request('POST', '/api/auth/login', {
//       body: { email, password }
//     });

//     if (login.response?.status !== 200 || !login.data.token) {
//       throw new Error('TEST_EMAIL/TEST_PASSWORD login failed.');
//     }

//     token = login.data.token;
//   } else {
//     email = `a2-load-${Date.now()}@example.test`;

//     password =
//       `DevLoad-${require('node:crypto')
//         .randomBytes(12)
//         .toString('hex')}`;

//     const signup = await request('POST', '/api/auth/signup', {
//       body: {
//         name: 'A-2 Local Load Probe',
//         email,
//         password
//       }
//     });

//     if (signup.response?.status !== 201 || !signup.data.token) {
//       throw new Error(
//         `Signup failed with HTTP ${signup.response?.status || 'network error'}.`
//       );
//     }

//     token = signup.data.token;

//     console.log(`Created test account: ${email}`);
//   }

//   // Each route receives exactly 40 requests.
//   // At most 5 requests run concurrently per batch.
//   const routes = [
//     ['GET', '/api/health'],
//     ['GET', '/api/products'],
//     ['GET', '/api/resource-demo?work=10000'],
//     ['POST', '/api/auth/login', {
//       body: { email, password }
//     }],
//     ['GET', '/api/profile', { token }],
//     ['GET', '/api/orders', { token }],
//     ['GET', '/api/metrics', {}]
//   ];

//   console.log('\nStarting request batches...');

//   for (const [method, path, options = {}] of routes) {
//     await runBatch(method, path, options);

//     // Pause between batches to reduce burst pressure.
//     await new Promise(resolve => setTimeout(resolve, 1000));
//   }

//   // Send one additional write request to exercise order creation.
//   console.log('\nTesting transactional order creation...');

//   const order = await request('POST', '/api/orders', {
//     token,
//     body: {
//       items: [
//         {
//           productId: 1,
//           quantity: 1
//         }
//       ]
//     }
//   });

//   console.log(
//     `POST /api/orders: HTTP ${order.response?.status || 'network error'}`
//   );

//   // Print statistics.
//   console.log('\n======================================');
//   console.log(' Results');
//   console.log('======================================');

//   for (const [route, record] of stats) {
//     const times = [...record.times].sort((a, b) => a - b);

//     const p95 = times.length
//       ? times[Math.floor((times.length - 1) * 0.95)].toFixed(1)
//       : 'n/a';

//     console.log(
//       `${route.padEnd(42)} ` +
//       `statuses=${JSON.stringify(record.statuses)} ` +
//       `p95=${p95}ms` +
//       (record.errors ? ` networkErrors=${record.errors}` : '')
//     );
//   }

//   console.log('\nDashboard: http://localhost:3001/');
//   console.log('HAProxy stats: http://localhost:9999/stats');
//   console.log('Container resources: docker stats');
// }

// main().catch(error => {
//   console.error(`\nProbe failed: ${error.message}`);
//   process.exitCode = 1;
// });
