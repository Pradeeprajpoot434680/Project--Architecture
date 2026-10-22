#!/usr/bin/env node
// Generate bounded per-client bursts against the localhost-only A-2 test port.
const { base, boundedEnv, documentationIp, waitForCleanWindow, runBatch, printBatch } = require('./common');

async function main() {
  const clients = boundedEnv('CLIENTS', 5, 1, 8);
  const concurrency = boundedEnv('CONCURRENCY', 10, 1, 20);
  const work = boundedEnv('WORK', 10000, 1, 50000);
  const path = `/api/resource-demo?work=${work}`;
  console.log(`Bounded load generator → ${base.origin}${path} (${clients} client IPs, at most ${clients * 200} requests)`);
  await waitForCleanWindow();

  for (let i = 0; i < clients; i++) {
    const ip = documentationIp(i + 100);
    const count = 1 + Math.floor(Math.random() * 200);
    const startedAt = performance.now();
    const result = await runBatch(ip, count, concurrency, path);
    printBatch(`Load client ${i + 1}/${clients}`, ip, result, (performance.now() - startedAt) / 1000);
  }
  console.log('\nEach client holds one IP for its full 1–200 request burst; the next burst uses a different test IP.');
  console.log('Dashboard: http://localhost:3001/ · container detail: docker stats');
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
