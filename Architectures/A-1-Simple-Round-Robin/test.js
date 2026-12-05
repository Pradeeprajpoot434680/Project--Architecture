#!/usr/bin/env node

'use strict';

const BASE_URL = process.env.BASE_URL || 'http://localhost:8080';

// Bounded test settings
const CONCURRENCY = Number(process.env.CONCURRENCY || 5);
const MAX_REQUESTS = Number(process.env.MAX_REQUESTS || 200);
const REPORT_INTERVAL = Number(process.env.REPORT_INTERVAL || 25);

// Login credentials for an existing test account
const TEST_EMAIL = process.env.TEST_EMAIL;
const TEST_PASSWORD = process.env.TEST_PASSWORD;

// Validate configuration
if (
  !Number.isInteger(CONCURRENCY) ||
  CONCURRENCY < 1 ||
  CONCURRENCY > 5 ||
  !Number.isInteger(MAX_REQUESTS) ||
  MAX_REQUESTS < 1 ||
  MAX_REQUESTS > 10000 ||
  !Number.isInteger(REPORT_INTERVAL) ||
  REPORT_INTERVAL < 1
) {
  console.error('Invalid configuration.');
  console.error('CONCURRENCY: 1-5');
  console.error('MAX_REQUESTS: 1-10000');
  process.exit(1);
}

const base = new URL(BASE_URL);

// Restrict the test to localhost by default.
if (
  !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) &&
  process.env.ALLOW_REMOTE !== '1'
) {
  console.error('Refusing non-local target.');
  console.error('Set ALLOW_REMOTE=1 only for an authorized test target.');
  process.exit(1);
}

const stats = {
  total: 0,
  completed: 0,
  failed: 0,
  inFlight: 0,
  statusCodes: {},
  endpoints: {},
  backends: {},
  startTime: 0,
  latencies: []
};

let stopping = false;

function getEndpointStats(path) {
  if (!stats.endpoints[path]) {
    stats.endpoints[path] = {
      requests: 0,
      errors: 0,
      statuses: {},
      latencies: []
    };
  }

  return stats.endpoints[path];
}

async function sendRequest(method, path, options = {}) {
  const endpoint = getEndpointStats(path);
  const started = performance.now();

  stats.total++;
  stats.inFlight++;
  endpoint.requests++;

  const headers = {
    Accept: 'application/json'
  };

  let body;

  if (options.body) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  try {
    const response = await fetch(new URL(path, base), {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(10000)
    });

    const elapsed = performance.now() - started;
    const responseText = await response.text();

    let data = {};

    try {
      data = JSON.parse(responseText);
    } catch {
      // Response was not JSON.
    }

    stats.completed++;
    stats.statusCodes[response.status] =
      (stats.statusCodes[response.status] || 0) + 1;

    endpoint.statuses[response.status] =
      (endpoint.statuses[response.status] || 0) + 1;

    stats.latencies.push(elapsed);
    endpoint.latencies.push(elapsed);

    // Count HTTP errors separately from successful HTTP responses.
    if (response.status >= 400) {
      endpoint.errors++;
      stats.failed++;
    }

    // Optional backend identification.
    const backend =
      response.headers.get('x-backend-id') ||
      response.headers.get('x-instance-id') ||
      data.instanceId ||
      data.instance_id;

    if (backend) {
      stats.backends[backend] = (stats.backends[backend] || 0) + 1;
    }

    if (stats.completed % REPORT_INTERVAL === 0) {
      printProgress();
    }

    return {
      status: response.status,
      elapsed,
      data
    };
  } catch (error) {
    endpoint.errors++;
    stats.failed++;

    const elapsed = performance.now() - started;
    stats.latencies.push(elapsed);
    endpoint.latencies.push(elapsed);

    console.error(
      `Request failed: ${method} ${path}: ${error.message}`
    );

    return {
      status: 0,
      elapsed,
      error: error.message
    };
  } finally {
    stats.inFlight--;
  }
}

function percentile(values, fraction) {
  if (!values.length) return 0;

  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.ceil(fraction * sorted.length) - 1;

  return sorted[Math.max(0, index)];
}

function average(values) {
  if (!values.length) return 0;

  return values.reduce((sum, value) => sum + value, 0) /
    values.length;
}

function printProgress() {
  const elapsed = (performance.now() - stats.startTime) / 1000;

  console.log(
    `[Progress] completed=${stats.completed}` +
    ` failed=${stats.failed}` +
    ` active=${stats.inFlight}` +
    ` elapsed=${elapsed.toFixed(1)}s`
  );
}

function printSummary() {
  const elapsed = (performance.now() - stats.startTime) / 1000;

  console.log('\n========================================');
  console.log(' ARCHITECTURE 1 TEST RESULTS');
  console.log('========================================');

  console.log(`Target:              ${base.origin}`);
  console.log(`Total requests:      ${stats.total}`);
  console.log(`Completed requests:  ${stats.completed}`);
  console.log(`Failed requests:     ${stats.failed}`);
  console.log(`Duration:            ${elapsed.toFixed(2)} seconds`);
  console.log(
    `Throughput:          ${
      elapsed > 0 ? (stats.completed / elapsed).toFixed(2) : '0.00'
    } requests/second`
  );

  console.log('\nHTTP STATUS CODES');

  console.log(JSON.stringify(stats.statusCodes, null, 2));

  console.log('\nENDPOINT RESULTS');

  for (const [path, endpoint] of Object.entries(stats.endpoints)) {
    console.log(`\n${path}`);
    console.log(`  Requests: ${endpoint.requests}`);
    console.log(`  Errors:   ${endpoint.errors}`);
    console.log(`  Statuses: ${JSON.stringify(endpoint.statuses)}`);
    console.log(
      `  Average:  ${average(endpoint.latencies).toFixed(2)} ms`
    );
    console.log(
      `  P95:      ${percentile(endpoint.latencies, 0.95).toFixed(2)} ms`
    );
    console.log(
      `  P99:      ${percentile(endpoint.latencies, 0.99).toFixed(2)} ms`
    );
  }

  console.log('\nBACKEND DISTRIBUTION');

  if (Object.keys(stats.backends).length) {
    console.log(JSON.stringify(stats.backends, null, 2));
  } else {
    console.log(
      'Backend ID not exposed by the API. ' +
      'Inspect HAProxy logs or query each backend directly.'
    );
  }

  console.log('\nHAProxy statistics: http://localhost:9999/stats');
  console.log('Dashboard:          http://localhost:3001/');
  console.log('Container metrics:  docker stats');

  console.log('\n========================================');
}

async function main() {
  console.log('========================================');
  console.log(' ARCHITECTURE 1 LOAD TEST');
  console.log('========================================');
  console.log(`HAProxy URL:  ${base.origin}`);
  console.log(`Concurrency:  ${CONCURRENCY}`);
  console.log(`Max requests: ${MAX_REQUESTS}`);
  console.log('Endpoints:    /api/products, /api/auth/login');
  console.log('========================================\n');

  // Check whether HAProxy and the backend pool are available.
  const health = await sendRequest('GET', '/api/health');

  if (health.status !== 200) {
    throw new Error(
      `Health check failed with HTTP ${health.status}. ` +
      'Check Docker Compose and HAProxy.'
    );
  }

  if (!TEST_EMAIL || !TEST_PASSWORD) {
    throw new Error(
      'Set TEST_EMAIL and TEST_PASSWORD to an existing test account.'
    );
  }

  // Confirm credentials before starting the load test.
  const login = await sendRequest('POST', '/api/auth/login', {
    body: {
      email: TEST_EMAIL,
      password: TEST_PASSWORD
    }
  });

  if (login.status !== 200) {
    throw new Error(
      `Login validation failed with HTTP ${login.status}. ` +
      'Check your test account and authentication endpoint.'
    );
  }

  // Exclude setup requests from the load-test counters.
  stats.total = 0;
  stats.completed = 0;
  stats.failed = 0;
  stats.statusCodes = {};
  stats.endpoints = {};
  stats.backends = {};
  stats.latencies = [];

  stats.startTime = performance.now();

  const jobs = [
    {
      method: 'GET',
      path: '/api/products'
    },
    {
      method: 'POST',
      path: '/api/auth/login',
      body: {
        email: TEST_EMAIL,
        password: TEST_PASSWORD
      }
    }
  ];

  let cursor = 0;

  // Continuous worker loop, bounded by MAX_REQUESTS.
  async function worker() {
    while (!stopping) {
      const jobIndex = cursor++;

      if (jobIndex >= MAX_REQUESTS) {
        break;
      }

      const job = jobs[jobIndex % jobs.length];

      await sendRequest(job.method, job.path, {
        body: job.body
      });
    }
  }

  // Handle Ctrl+C gracefully.
  process.once('SIGINT', () => {
    stopping = true;
    console.log('\nStopping after active requests finish...');
  });

  await Promise.all(
    Array.from(
      { length: CONCURRENCY },
      () => worker()
    )
  );

  printSummary();
}

main().catch(error => {
  console.error(`\nTest failed: ${error.message}`);
  process.exitCode = 1;
});
