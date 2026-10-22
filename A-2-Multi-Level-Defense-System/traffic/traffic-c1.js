#!/usr/bin/env node

// ==================================================
// A-2 TRAFFIC TEST 1: C1
//
// Routing:
// Client -> L1 -> L2 -> C1
//
// Behavior:
// 1. Generate a random simulated client IP.
// 2. Send 45 requests using that IP.
// 3. Generate another IP.
// 4. Repeat forever.
//
// Target: http://localhost:18080
// Requests per IP: 45
// Concurrency: 5
// ==================================================

const BASE_URL =
  process.env.BASE_URL || 'http://localhost:18080';

const REQUESTS_PER_IP = 45;
const CONCURRENCY = 20;
const ROUTE = '/api/health';

// Delay between requests handled by each worker.
// This helps keep the per-IP request rate below 50/10 seconds.
const REQUEST_DELAY_MS = 250;

const stats = {
  totalRequests: 0,
  totalErrors: 0,
  totalIPs: 0,
  statuses: {},
  startedAt: Date.now()
};

// Generate a random documentation-range IPv4 address.
// These addresses are used as simulated identities, not
// as the machine's actual network source IP.
function generateRandomIP() {
  const secondOctet = 0;
  const thirdOctet = Math.floor(Math.random() * 256);
  const fourthOctet = Math.floor(Math.random() * 254) + 1;

  return `192.0.2.${fourthOctet}`;
}

// Wait for a specified duration.
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Send one request using the selected simulated IP.
async function sendRequest(clientIP, requestNumber) {
  try {
    const response = await fetch(
      new URL(ROUTE, BASE_URL),
      {
        method: 'GET',
        headers: {
          accept: 'application/json',
          'X-Forwarded-For': clientIP
        },
        signal: AbortSignal.timeout(15000)
      }
    );

    // Consume the response body.
    await response.arrayBuffer();

    stats.totalRequests++;

    stats.statuses[response.status] =
      (stats.statuses[response.status] || 0) + 1;

    console.log(
      `[${new Date().toISOString()}] ` +
      `IP=${clientIP} ` +
      `Request=${requestNumber}/${REQUESTS_PER_IP} ` +
      `Status=${response.status} ` +
      `Total=${stats.totalRequests}`
    );
  } catch (error) {
    stats.totalRequests++;
    stats.totalErrors++;

    console.error(
      `IP=${clientIP} ` +
      `Request=${requestNumber}/${REQUESTS_PER_IP} ` +
      `Error=${error.message}`
    );
  }
}

// Send 45 requests for one simulated IP.
// At most CONCURRENCY requests run simultaneously.
async function send45Requests(clientIP) {
  console.log('\n========================================');
  console.log(`Starting client IP: ${clientIP}`);
  console.log(`Requests: ${REQUESTS_PER_IP}`);
  console.log(`Concurrency: ${CONCURRENCY}`);
  console.log('Expected backend: C1');
  console.log('========================================\n');

  let cursor = 0;

  const workers = Array.from(
    { length: CONCURRENCY },
    async () => {
      while (true) {
        const index = cursor++;

        if (index >= REQUESTS_PER_IP) {
          break;
        }

        await sendRequest(clientIP, index + 1);

        await sleep(REQUEST_DELAY_MS);
      }
    }
  );

  await Promise.all(workers);

  console.log(
    `\nFinished IP ${clientIP}: ` +
    `${REQUESTS_PER_IP} requests attempted.\n`
  );
}

// Print periodic statistics.
function startStatsReporter() {
  setInterval(() => {
    const elapsedSeconds = (
      (Date.now() - stats.startedAt) / 1000
    ).toFixed(1);

    console.log('\n========== RUNNING STATISTICS ==========');
    console.log(`Elapsed: ${elapsedSeconds}s`);
    console.log(`Unique IP batches: ${stats.totalIPs}`);
    console.log(`Total requests: ${stats.totalRequests}`);
    console.log(`Total errors: ${stats.totalErrors}`);
    console.log(
      `HTTP statuses: ${JSON.stringify(stats.statuses)}`
    );
    console.log('========================================\n');
  }, 10000);
}

// Main infinite loop.
async function main() {
  console.log('========================================');
  console.log(' A-2 CONTINUOUS C1 TRAFFIC GENERATOR');
  console.log('========================================');

  console.log(`Target: ${BASE_URL}`);
  console.log(`Requests per IP: ${REQUESTS_PER_IP}`);
  console.log(`Concurrency: ${CONCURRENCY}`);
  console.log('Mode: CONTINUOUS');
  console.log('Stop with Ctrl+C.');

  startStatsReporter();

  while (true) {
    const clientIP = generateRandomIP();

    stats.totalIPs++;

    await send45Requests(clientIP);
  }
}

main().catch(error => {
  console.error('Fatal error:', error);
  process.exitCode = 1;
});
