const base = new URL(process.env.BASE_URL || process.env.TARGET_URL || 'http://localhost:18080');
if (!['localhost', '127.0.0.1', '::1', 'l1'].includes(base.hostname) || base.port !== '18080') {
  console.error('Refusing target. These scripts only support L1’s simulation listener on port 18080 (localhost from the host, or l1 from the Compose network).');
  process.exit(2);
}

function boundedEnv(name, fallback, minimum, maximum) {
  const value = Number(process.env[name] || fallback);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be ${minimum}–${maximum}.`);
  }
  return value;
}

function documentationIp(index) {
  const blocks = ['198.51.100', '203.0.113', '192.0.2'];
  const block = blocks[Math.floor(index / 254) % blocks.length];
  const octet = (index % 254) + 1;
  return `${block}.${octet}`;
}

async function waitForCleanWindow() {
  console.log('Waiting 11 seconds for the previous 10-second rate window to clear…');
  await new Promise(resolve => setTimeout(resolve, 11_000));
}

async function sendOne(clientIp, path) {
  const startedAt = performance.now();
  try {
    const response = await fetch(new URL(path, base), {
      headers: { accept: 'application/json', 'x-forwarded-for': clientIp },
      signal: AbortSignal.timeout(10_000)
    });
    await response.arrayBuffer();
    return {
      status: response.status,
      backend: response.headers.get('x-backend-instance') || '(header missing)',
      latencyMs: performance.now() - startedAt
    };
  } catch (error) {
    return { error: error.message, latencyMs: performance.now() - startedAt };
  }
}

async function runBatch(clientIp, count, concurrency, path, delayRange = null) {
  const result = { statuses: {}, backends: {}, latencies: [], errors: 0 };
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(count, concurrency) }, async () => {
    while (cursor < count) {
      cursor++;
      const item = await sendOne(clientIp, path);
      result.latencies.push(item.latencyMs);
      if (item.error) result.errors++;
      else {
        result.statuses[item.status] = (result.statuses[item.status] || 0) + 1;
        result.backends[item.backend] = (result.backends[item.backend] || 0) + 1;
      }
      if (delayRange && cursor < count) {
        const [minimum, maximum] = delayRange;
        await new Promise(resolve => setTimeout(resolve, minimum + Math.random() * (maximum - minimum)));
      }
    }
  }));
  return result;
}

function percentile(values, fraction) {
  if (!values.length) return 'n/a';
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(1);
}

function printBatch(label, clientIp, result, elapsedSeconds) {
  const httpFailures = Object.entries(result.statuses)
    .filter(([status]) => Number(status) < 200 || Number(status) >= 400)
    .reduce((sum, [, count]) => sum + count, 0);
  const max = result.latencies.length
    ? Math.max(...result.latencies).toFixed(1)
    : 'n/a';
  console.log(`${label} · ${clientIp} · ${result.latencies.length} requests · ${elapsedSeconds.toFixed(2)}s`);
  console.log(`  backend distribution: ${JSON.stringify(result.backends)}`);
  console.log(`  statuses: ${JSON.stringify(result.statuses)} · HTTP failures: ${httpFailures} · network errors: ${result.errors}`);
  console.log(`  throughput ${(result.latencies.length / Math.max(elapsedSeconds, 0.001)).toFixed(1)} req/s · p50 ${percentile(result.latencies, 0.50)}ms · p95 ${percentile(result.latencies, 0.95)}ms · max ${max}ms`);
}

async function runClientProfile({ title, clients, requestsForClient, path, concurrency, expected }) {
  console.log(`${title} → ${base.origin}${path}`);
  console.log(`${clients} distinct client IPs · concurrency ${concurrency} per client`);
  console.log(`Expected routing at X=100: ${expected}`);
  console.log('Waiting for a clean 10-second HAProxy window before starting.');
  await waitForCleanWindow();

  for (let index = 0; index < clients; index++) {
    const clientIp = documentationIp(index + 40);
    const count = requestsForClient(index);
    const startedAt = performance.now();
    const result = await runBatch(clientIp, count, concurrency, path);
    printBatch(`Client ${index + 1}/${clients} · ${count} requests/IP`, clientIp, result, (performance.now() - startedAt) / 1000);
  }
}

module.exports = { base, boundedEnv, documentationIp, waitForCleanWindow, runBatch, printBatch, runClientProfile };
