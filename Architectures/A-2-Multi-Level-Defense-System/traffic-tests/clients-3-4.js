#!/usr/bin/env node
// Each simulated source IP sends 3–4 CPU-demo requests in a while loop.

const { randomInt } = require('node:crypto');
const { boundedEnv, runClientProfile } = require('./common');

runClientProfile({
  title: 'Low-rate client profile',
  clients: boundedEnv('CLIENTS', 20, 1, 50),

  requestsForClient: () => randomInt(3, 5),

  path: '/api/resource-demo?work=10000',

  concurrency: boundedEnv('CONCURRENCY', 4, 1, 20),

  expected: 'all 3–4 requests/IP go to C1',

  // Requests are generated continuously in a while loop.
  async requestLoop(sendRequest, requestCount) {
    let sent = 0;

    while (sent < requestCount) {
      await sendRequest();
      sent++;
    }
  }
}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});


// #!/usr/bin/env node
// // Each simulated source IP sends a small 3–4 request CPU-demo burst.
// const { randomInt } = require('node:crypto');
// const { boundedEnv, runClientProfile } = require('./common');

// runClientProfile({
//   title: 'Low-rate client profile',
//   clients: boundedEnv('CLIENTS', 20, 1, 50),
//   requestsForClient: () => randomInt(3, 5),
//   path: '/api/resource-demo?work=10000',
//   concurrency: boundedEnv('CONCURRENCY', 4, 1, 20),
//   expected: 'all 3–4 requests/IP go to C1'
// }).catch(error => {
//   console.error(error.message);
//   process.exitCode = 1;
// });
