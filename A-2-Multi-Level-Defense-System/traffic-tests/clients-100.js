#!/usr/bin/env node
// Each simulated source IP sends exactly 100 CPU-demo requests.
const { boundedEnv, runClientProfile } = require('./common');

runClientProfile({
  title: 'Medium-rate client profile',
  clients: boundedEnv('CLIENTS', 4, 1, 10),
  requestsForClient: () => 100,
  path: '/api/resource-demo?work=10000',
  concurrency: boundedEnv('CONCURRENCY', 10, 1, 20),
  expected: 'C1 50 · C2 50 requests per client; no traffic to C3/C4'
}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
