#!/usr/bin/env node
// Continuous bounded load probe for a local/dev API you own.
//
// Features:
// - Random batches of 40–100 requests.
// - Configurable concurrency, limited to 5.
// - Simulated client IPs using documentation-only addresses.
// - Per-route HTTP status and latency statistics.
// - Graceful shutdown with Ctrl+C.
// - Optional authentication using existing test credentials.
//
// The default target is A-2's localhost-only simulation listener (port 18080),
// which explicitly tracks these reserved test IPs. Port 8080 ignores spoofed
// forwarding headers and counts the real connected client instead.

const base = new URL(
  process.env.BASE_URL || 'http://localhost:18080'
);

const ALLOWED_HOSTS = [
  'localhost',
  '127.0.0.1',
  '::1'
];

if (
  !ALLOWED_HOSTS.includes(base.hostname) ||
  base.port !== '18080'
) {
  console.error(
    'This script simulates client IPs and must use the localhost-only A-2 test listener: http://localhost:18080. Port 8080 intentionally ignores client-supplied X-Forwarded-For.'
  );

  process.exit(2);
}

const MIN_REQUESTS_PER_BATCH = 40;
const MAX_REQUESTS_PER_BATCH = 100;
const DEFAULT_CONCURRENCY = 5;
const PAUSE_BETWEEN_BATCHES_MS = 1000;
const REQUEST_TIMEOUT_MS = 10000;

// Keep concurrency bounded to avoid overwhelming the local application.
const concurrency = Number(
  process.env.CONCURRENCY || DEFAULT_CONCURRENCY
);

if (
  !Number.isInteger(concurrency) ||
  concurrency < 1 ||
  concurrency > 5
) {
  console.error('CONCURRENCY must be between 1 and 5.');
  process.exit(2);
}

let stopping = false;
let batchNumber = 0;

const stats = new Map();

let totalRequests = 0;
let totalSuccess = 0;
let total429 = 0;
let totalErrors = 0;
const backendCounts = new Map();

const latencySamples = [];

process.on('SIGINT', () => {
  if (stopping) return;

  stopping = true;
  console.log('\nShutdown requested. Finishing in-flight requests...');
});

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function randomBatchSize() {
  return (
    Math.floor(
      Math.random() *
        (MAX_REQUESTS_PER_BATCH - MIN_REQUESTS_PER_BATCH + 1)
    ) + MIN_REQUESTS_PER_BATCH
  );
}

// RFC 5737 documentation-only addresses.
// These are simulated client identifiers, not actual network addresses.
function simulatedClientIp(index) {
  const thirdOctet = Math.floor(index / 254) % 3;
  const fourthOctet = (index % 254) + 1;

  const ranges = [
    '192.0.2',
    '198.51.100',
    '203.0.113'
  ];

  return `${ranges[thirdOctet]}.${fourthOctet}`;
}

function getRouteStats(key) {
  if (!stats.has(key)) {
    stats.set(key, {
      statuses: {},
      times: [],
      errors: 0
    });
  }

  return stats.get(key);
}

async function request(
  method,
  path,
  {
    body,
    token,
    clientIp
  } = {}
) {
  const key = `${method} ${path}`;
  const record = getRouteStats(key);

  const headers = {
    accept: 'application/json'
  };

  if (body !== undefined) {
    headers['content-type'] = 'application/json';
  }

  if (token) {
    headers.authorization = `Bearer ${token}`;
  }

  // This is a simulated identity for a controlled local test.
  // A correctly configured trusted proxy must decide whether
  // this header is safe to use.
  if (clientIp) {
    headers['x-forwarded-for'] = clientIp;
  }

  const start = performance.now();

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
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      }
    );

    const duration = performance.now() - start;

    // Consume the response so connections can be reused.
    const responseText = await response.text();
    const backend = response.headers.get('x-backend-instance') || 'unknown';
    backendCounts.set(backend, (backendCounts.get(backend) || 0) + 1);

    record.statuses[response.status] =
      (record.statuses[response.status] || 0) + 1;

    record.times.push(duration);

    totalRequests++;
    latencySamples.push(duration);

    if (response.status === 429) {
      total429++;
    } else if (response.ok) {
      totalSuccess++;
    } else {
      totalErrors++;
    }

    console.log(
      `${method} ${path} | ` +
      `Client: ${clientIp || 'default'} | ` +
      `Backend: ${backend} | ` +
      `HTTP ${response.status} | ` +
      `${duration.toFixed(1)} ms`
    );

    let data = {};

    try {
      data = JSON.parse(responseText);
    } catch {
      // The endpoint may return plain text or an empty response.
    }

    return {
      response,
      data
    };
  } catch (error) {
    const duration = performance.now() - start;

    record.errors++;

    totalRequests++;
    totalErrors++;

    console.log(
      `${method} ${path} | ` +
      `Client: ${clientIp || 'default'} | ` +
      'Backend: unavailable | ' +
      `ERROR: ${error.message} | ` +
      `${duration.toFixed(1)} ms`
    );

    return {
      error
    };
  }
}

async function runBatch(label, jobs) {
  console.log('\n====================================');
  console.log(`Batch: ${batchNumber}`);
  console.log(`Target: ${base.origin}`);
  console.log(`Route: ${label}`);
  console.log(`Requests: ${jobs.length}`);
  console.log(`Concurrency: ${concurrency}`);
  console.log('====================================\n');

  let cursor = 0;

  await Promise.all(
    Array.from(
      {
        length: Math.min(concurrency, jobs.length)
      },
      async () => {
        while (!stopping && cursor < jobs.length) {
          const job = jobs[cursor++];

          await job();
        }
      }
    )
  );

  console.log('\nBatch completed.');
  console.log(`Total requests: ${totalRequests}`);
  console.log(`Successful responses: ${totalSuccess}`);
  console.log(`HTTP 429 responses: ${total429}`);
  console.log(`Errors: ${totalErrors}`);
  console.log(`Backends: ${JSON.stringify(Object.fromEntries(backendCounts))}`);
}

function percentile(values, fraction) {
  if (values.length === 0) {
    return 'n/a';
  }

  const sorted = [...values].sort((a, b) => a - b);

  const index = Math.ceil(sorted.length * fraction) - 1;

  return sorted[Math.max(0, index)].toFixed(1);
}

function printSummary() {
  console.log('\n========== FINAL SUMMARY ==========');
  console.log(`Target: ${base.origin}`);
  console.log(`Total requests: ${totalRequests}`);
  console.log(`Successful responses: ${totalSuccess}`);
  console.log(`HTTP 429 responses: ${total429}`);
  console.log(`Errors: ${totalErrors}`);
  console.log(
    `P95 latency: ${percentile(latencySamples, 0.95)} ms`
  );

  console.log('\nPer-route statistics:');

  for (const [route, record] of stats) {
    console.log(
      `${route.padEnd(42)} ` +
      `statuses=${JSON.stringify(record.statuses)} ` +
      `p95=${percentile(record.times, 0.95)}ms ` +
      `errors=${record.errors}`
    );
  }

  console.log('===================================\n');
}

async function main() {
  console.log(`Target: ${base.origin}`);
  console.log('Continuous local load test started.');
  console.log('Press Ctrl+C to stop.');

  // Confirm the API is healthy before starting.
  const health = await request(
    'GET',
    '/api/health',
    { clientIp: '192.0.2.254' }
  );

  if (health.error || health.response.status !== 200) {
    throw new Error(
      'API health check failed. Start the application and retry.'
    );
  }

  let email = process.env.TEST_EMAIL;
  let password = process.env.TEST_PASSWORD;
  let token;

  // Authenticate only when credentials are provided.
  if (email && password) {
    const login = await request(
      'POST',
      '/api/auth/login',
      {
        body: {
          email,
          password
        },
        clientIp: '192.0.2.253'
      }
    );

    if (login.response?.status !== 200) {
      throw new Error(
        'TEST_EMAIL/TEST_PASSWORD login failed.'
      );
    }

    token = login.data.token;

    if (!token) {
      throw new Error(
        'Login succeeded, but the response did not contain a token.'
      );
    }
  }

  // Exercise read-only routes to avoid repeatedly creating
  // accounts, placing orders, or modifying application data.
  const routes = [
    {
      method: 'GET',
      path: '/api/health'
    },
    {
      method: 'GET',
      path: '/api/products'
    },
    {
      method: 'GET',
      path: '/api/metrics'
    }
  ];

  while (!stopping) {
    batchNumber++;

    const requestCount = randomBatchSize();

    for (const route of routes) {
      if (stopping) break;

      const jobs = Array.from(
        {
          length: requestCount
        },
        (_, index) => {
          const clientIp = simulatedClientIp(
            (batchNumber - 1) * requestCount + index
          );

          return () =>
            request(
              route.method,
              route.path,
              {
                token,
                clientIp
              }
            );
        }
      );

      await runBatch(
        `${route.method} ${route.path}`,
        jobs
      );
    }

    if (!stopping) {
      console.log(
        `\nWaiting ${PAUSE_BETWEEN_BATCHES_MS} ms before the next batch...`
      );

      await sleep(PAUSE_BETWEEN_BATCHES_MS);
    }
  }

  printSummary();
}

main().catch(error => {
  console.error('\nLoad test failed:', error.message);

  printSummary();

  process.exitCode = 1;
});
