// #!/usr/bin/env node
// // Simulate separate low-volume clients using the localhost-only A-2 test port.
// const { base, boundedEnv, documentationIp, waitForCleanWindow, runBatch, printBatch } = require('./common');

// async function main() {
//   const clients = boundedEnv('CLIENTS', 5, 1, 20);
//   const maxDelayMs = boundedEnv('MAX_DELAY_MS', 200, 50, 1000);
//   console.log(`Genuine-user simulation → ${base.origin}/api/products (${clients} distinct test IPs)`);
//   await waitForCleanWindow();

//   for (let i = 0; i < clients; i++) {
//     const ip = documentationIp(i);
//     const count = 1 + Math.floor(Math.random() * 30);
//     const startedAt = performance.now();
//     const result = await runBatch(ip, count, 1, '/api/products', [50, maxDelayMs]);
//     printBatch(`Client ${i + 1}/${clients}`, ip, result, (performance.now() - startedAt) / 1000);
//   }
//   console.log('\nEach simulated client uses a new documentation-only IP and sends 1–30 requests at a human-paced interval.');
//   console.log('Dashboard: http://localhost:3001/');
// }

// main().catch(error => { console.error(error.message); process.exitCode = 1; });


// #!/usr/bin/env node

// Simulate continuous, low-volume test clients using the localhost-only A-2 test port.
const {
  base,
  boundedEnv,
  documentationIp,
  waitForCleanWindow,
  runBatch,
  printBatch
} = require('./common');

async function main() {
  const clients = boundedEnv('CLIENTS', 5, 1, 20);

  console.log(
    `Continuous test simulation → ${base.origin}/api/products`
  );
  console.log(`Clients per cycle: ${clients}`);
  console.log('Mode: Infinite loop\n');

  await waitForCleanWindow();

  let cycle = 0;

  while (true) {
    cycle++;

    console.log(`\n========== Cycle ${cycle} ==========`);

    for (let i = 0; i < clients; i++) {
      // Generate a random request count between 1 and 30.
      const count = 1 + Math.floor(Math.random() * 30);

      // Use a documentation-only IP for testing.
      const ip = documentationIp(i);

      const startedAt = performance.now();

      try {
        // Remove intentional delays by setting the delay range to zero.
        // This requires runBatch() to support a zero-delay range.
        const result = await runBatch(
          ip,
          count,
          1,
          '/api/products',
          [0, 0]
        );

        const elapsed = (performance.now() - startedAt) / 1000;

        printBatch(
          `Cycle ${cycle} | Client ${i + 1}/${clients} | Requests ${count}`,
          ip,
          result,
          elapsed
        );
      } catch (error) {
        console.error(
          `Client ${i + 1} failed: ${error.message}`
        );
      }
    }
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
