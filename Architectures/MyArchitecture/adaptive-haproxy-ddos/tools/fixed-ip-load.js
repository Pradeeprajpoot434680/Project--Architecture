'use strict';

// Bounded load experiment for the local Compose lab. Each virtual client is
// assigned a real TCP source address, sends exactly N requests, then the
// generator moves to the next source address.
const http = require('node:http');
const { assignSourceIps } = require('./source-ips');

const [
  , , host = 'haproxy', portText = '8080',
  clientsText = '5', requestsText = '30', workersText = '3', workText = '100'
] = process.argv;

const port = Number(portText);
const clientCount = Number(clientsText);
const requestsPerIp = Number(requestsText);
const concurrency = Number(workersText);
const workMs = Number(workText);

if (host !== 'haproxy') {
  console.error('Run this bounded source-IP test inside the Compose loadgen container with host "haproxy".');
  process.exit(2);
}
if (!Number.isInteger(port) || port < 1 || port > 65535 ||
    !Number.isInteger(clientCount) || clientCount < 1 || clientCount > 54 ||
    !Number.isInteger(requestsPerIp) || requestsPerIp < 1 || requestsPerIp > 100 ||
    !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10 ||
    !Number.isInteger(workMs) || workMs < 0 || workMs > 700) {
  console.error('Limits: clients 1–54, requests/IP 1–100, concurrency 1–10, work ms 0–700.');
  process.exit(2);
}

let sourceIps;
try {
  sourceIps = assignSourceIps(clientCount, host);
} catch (error) {
  console.error(`Could not prepare distinct source IPs: ${error.message}`);
  process.exit(2);
}

const agent = new http.Agent({ keepAlive: true, maxSockets: concurrency });
const results = { sent: 0, statusCodes: {}, backends: {}, latenciesMs: [], failures: 0 };
const path = workMs > 0 ? `/work?ms=${workMs}` : '/';

function sendOne(ip, clientIndex, requestIndex) {
  return new Promise(resolve => {
    const started = process.hrtime.bigint();
    const requestId = `ip-${clientIndex + 1}-req-${requestIndex}`;
    const req = http.request({
      hostname: host,
      port,
      path,
      method: 'GET',
      agent,
      localAddress: ip,
      timeout: 15000,
      headers: { 'X-Lab-Request-Id': requestId, 'X-Lab-Client-Label': `ip-${clientIndex + 1}` }
    }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        const latency = Number(process.hrtime.bigint() - started) / 1e6;
        const status = res.statusCode || 0;
        let backend = 'unavailable';
        try { backend = JSON.parse(body).container || backend; } catch { /* HAProxy errors are not backend JSON. */ }
        results.sent++;
        results.statusCodes[status] = (results.statusCodes[status] || 0) + 1;
        results.latenciesMs.push(latency);
        if (status >= 200 && status < 400 && backend !== 'unavailable') {
          results.backends[backend] = (results.backends[backend] || 0) + 1;
        } else {
          results.failures++;
        }
        console.log(JSON.stringify({ ip, requestId, status, backend, latencyMs: Number(latency.toFixed(2)) }));
        resolve();
      });
    });
    req.on('timeout', () => req.destroy(new Error('request timeout')));
    req.on('error', error => {
      results.sent++;
      results.failures++;
      results.statusCodes.ERROR = (results.statusCodes.ERROR || 0) + 1;
      console.log(JSON.stringify({ ip, requestId, status: 'ERROR', error: error.message }));
      resolve();
    });
    req.end();
  });
}

async function runIpBatch(ip, clientIndex) {
  console.log(JSON.stringify({ event: 'ip_batch_started', ip, requests: requestsPerIp }));
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, requestsPerIp) }, async () => {
    while (next < requestsPerIp) {
      const requestIndex = ++next;
      await sendOne(ip, clientIndex, requestIndex);
    }
  }));
  console.log(JSON.stringify({ event: 'ip_batch_finished', ip }));
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(2));
}

(async () => {
  console.log(JSON.stringify({ event: 'test_started', clientCount, requestsPerIp, totalRequests: clientCount * requestsPerIp, concurrency, workMs, sourceIps }));
  for (let i = 0; i < sourceIps.length; i++) await runIpBatch(sourceIps[i], i);
  agent.destroy();
  console.log(JSON.stringify({
    event: 'test_finished',
    sent: results.sent,
    failures: results.failures,
    statusCodes: results.statusCodes,
    backendDistribution: results.backends,
    latencyMs: { p50: percentile(results.latenciesMs, 0.50), p95: percentile(results.latenciesMs, 0.95), max: results.latenciesMs.length ? Number(Math.max(...results.latenciesMs).toFixed(2)) : null }
  }, null, 2));
})().catch(error => {
  agent.destroy();
  console.error(error);
  process.exitCode = 1;
});
