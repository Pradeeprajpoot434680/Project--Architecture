#!/usr/bin/env node
// Bounded load probe for a local/dev instance you own. It intentionally uses
// one simulated client IP per route batch, via X-Forwarded-For.
const base = new URL(process.env.BASE_URL || 'http://localhost:3000');
if (!['localhost', '127.0.0.1', '::1'].includes(base.hostname) && process.env.ALLOW_REMOTE !== '1') {
  console.error('Refusing non-local target. Set ALLOW_REMOTE=1 only for a system you own and are authorized to test.');
  process.exit(2);
}
const count = Number(process.env.COUNT || 100);
const concurrency = Number(process.env.CONCURRENCY || 5);
if (!Number.isInteger(count) || count < 1 || count > 100 || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 5) {
  console.error('COUNT must be 1–100 and CONCURRENCY must be 1–5.');
  process.exit(2);
}
const stats = new Map();
async function request(method, path, { body, token, clientIp } = {}) {
  const headers = { accept: 'application/json' };
  if (clientIp) headers['x-forwarded-for'] = clientIp;
  if (body) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const start = performance.now();
  try {
    const response = await fetch(new URL(path, base), { method, headers, body: body ? JSON.stringify(body) : undefined });
    const record = stats.get(`${method} ${path}`) || { statuses: {}, times: [] };
    record.statuses[response.status] = (record.statuses[response.status] || 0) + 1;
    record.times.push(performance.now() - start);
    stats.set(`${method} ${path}`, record);
    return { response, data: await response.json().catch(() => ({})) };
  } catch (error) {
    const record = stats.get(`${method} ${path}`) || { statuses: {}, times: [], errors: 0 };
    record.errors = (record.errors || 0) + 1;
    stats.set(`${method} ${path}`, record);
    return { error };
  }
}
async function runBatch(label, jobs) {
  console.log(`\n${label}: ${jobs.length} requests, concurrency ${concurrency}`);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
    while (cursor < jobs.length) await jobs[cursor++]();
  }));
}
async function main() {
  const health = await request('GET', '/api/health');
  if (health.error || health.response.status !== 200) throw new Error('API is not healthy; start the app and retry.');
  let email = process.env.TEST_EMAIL, password = process.env.TEST_PASSWORD, token;
  if (email && password) {
    const login = await request('POST', '/api/auth/login', { body: { email, password } });
    if (login.response?.status !== 200) throw new Error('TEST_EMAIL/TEST_PASSWORD login failed.');
    token = login.data.token;
  } else {
    email = `load-${Date.now()}@example.test`;
    password = `DevLoad-${require('node:crypto').randomBytes(12).toString('hex')}`;
    const signup = await request('POST', '/api/auth/signup', { body: { name: 'Local Load Probe', email, password } });
    if (signup.response?.status !== 201) throw new Error(`Signup failed with HTTP ${signup.response?.status || 'network error'}.`);
    token = signup.data.token;
    console.log(`Created local test account: ${email}`);
  }
  const routes = [
    ['GET', '/api/health'], ['GET', '/api/products'],
    ['GET', '/api/resource-demo?work=10000'],
    ['POST', '/api/auth/login', { body: { email, password } }],
    ['GET', '/api/profile', { token }], ['GET', '/api/orders', { token }],
    ['GET', '/api/metrics']
  ];
  for (const [index, [method, path, options]] of routes.entries()) {
    // RFC 5737 documentation-only addresses; never real client addresses.
    const clientIp = `198.51.100.${index + 1}`;
    await runBatch(`${method} ${path} (X-Forwarded-For: ${clientIp})`, Array.from({ length: count }, () => () => request(method, path, { ...options, clientIp })));
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  // One write request covers the transactional route without rapidly
  // exhausting seeded inventory or filling the development database.
  const order = await request('POST', '/api/orders', { token, clientIp: '198.51.100.20', body: { items: [{ productId: 1, quantity: 1 }] } });
  console.log(`\nPOST /api/orders: HTTP ${order.response?.status || 'network error'}`);
  console.log('\nResults (429 means the rate limiter is working):');
  for (const [route, record] of stats) {
    const times = record.times.sort((a, b) => a - b);
    const p95 = times.length ? times[Math.floor((times.length - 1) * .95)].toFixed(1) : 'n/a';
    console.log(`${route.padEnd(42)} ${JSON.stringify(record.statuses)} p95=${p95}ms${record.errors ? ` networkErrors=${record.errors}` : ''}`);
  }
  console.log('\nOpen http://localhost:3000/dashboard/ and run `docker stats` for the container view.');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
