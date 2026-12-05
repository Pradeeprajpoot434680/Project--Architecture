#!/usr/bin/env node
// Bounded local routing demonstration for the A-2 HAProxy topology.
// It uses the actual source address and intentionally does not spoof XFF.
const target = new URL(process.env.BASE_URL || 'http://localhost:8080');
if (!['localhost', '127.0.0.1', '::1'].includes(target.hostname) && process.env.ALLOW_REMOTE !== '1') {
  console.error('Refusing non-local target. Set ALLOW_REMOTE=1 only for a system you own and are authorized to test.');
  process.exit(2);
}

const count = Number(process.env.COUNT || 260);
const concurrency = Number(process.env.CONCURRENCY || 5);
if (!Number.isInteger(count) || count < 250 || count > 300 || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10) {
  console.error('COUNT must be 250–300 and CONCURRENCY must be 1–10.');
  process.exit(2);
}

async function main() {
  // Let the previous run age out of the 10-second HAProxy rate window.
  console.log('Waiting 11 seconds for a clean HAProxy observation window…');
  await new Promise(resolve => setTimeout(resolve, 11_000));

  const statuses = {};
  const instances = {};
  const latencies = [];
  const startedAt = performance.now();
  const preflightStarted = performance.now();
  const health = await fetch(new URL('/api/health', target), { signal: AbortSignal.timeout(3000) });
  latencies.push(performance.now() - preflightStarted);
  statuses[health.status] = (statuses[health.status] || 0) + 1;
  const preflightInstance = health.headers.get('x-backend-instance') || '(header missing)';
  instances[preflightInstance] = (instances[preflightInstance] || 0) + 1;
  await health.arrayBuffer();
  if (!health.ok) throw new Error(`A-2 health check returned HTTP ${health.status}.`);

  // The successful preflight is request 1 of the bounded total.
  let cursor = 1;
  await Promise.all(Array.from({ length: Math.min(concurrency, count - 1) }, async () => {
    while (cursor < count) {
      cursor++;
      const requestStartedAt = performance.now();
      try {
        const response = await fetch(new URL('/api/health', target), { signal: AbortSignal.timeout(5000) });
        latencies.push(performance.now() - requestStartedAt);
        statuses[response.status] = (statuses[response.status] || 0) + 1;
        const instance = response.headers.get('x-backend-instance') || '(header missing)';
        instances[instance] = (instances[instance] || 0) + 1;
        await response.arrayBuffer();
      } catch (error) {
        latencies.push(performance.now() - requestStartedAt);
        statuses.networkError = (statuses.networkError || 0) + 1;
        console.error(`Request ${cursor} failed: ${error.message}`);
      }
    }
  }));
  const elapsedSeconds = (performance.now() - startedAt) / 1000;
  const orderedLatencies = [...latencies].sort((a, b) => a - b);
  const percentile = p => orderedLatencies.length
    ? orderedLatencies[Math.ceil(orderedLatencies.length * p) - 1].toFixed(1)
    : 'n/a';

  console.log(`\nA-2 routing probe: ${count} requests, concurrency ${concurrency}, elapsed ${elapsedSeconds.toFixed(2)}s`);
  console.log('Results by backend (X-Backend-Instance):');
  for (const name of ['c1', 'c2', 'c3', 'c4']) console.log(`  ${name}: ${instances[name] || 0}`);
  for (const [name, amount] of Object.entries(instances)) {
    if (!['c1', 'c2', 'c3', 'c4'].includes(name)) console.log(`  ${name}: ${amount}`);
  }
  console.log(`HTTP statuses: ${JSON.stringify(statuses)}`);
  console.log(`Throughput: ${(count / elapsedSeconds).toFixed(1)} requests/s · latency p50=${percentile(0.50)}ms p95=${percentile(0.95)}ms`);
  console.log('\nExpected routing within one 10-second window: counts 1–50 → c1; 51–100 → c2; 101–150 → c3; 151+ → c4.');
  console.log('L1 routes requests 1–100 to L2 and request 101 onward to L3.');
  if (elapsedSeconds > 10) {
    console.log('The probe took longer than the observation window; lower load or increase concurrency (up to 10) and retry to observe c4.');
  }
  console.log('The backend has no application-level rate limiter; HAProxy handles request-rate classification and routing.');
  console.log('Live dashboard: http://localhost:3001/');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
