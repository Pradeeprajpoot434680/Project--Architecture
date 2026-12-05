const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const tiers = {
  L1: 'http://l1:9901/stats;csv',
  L2: 'http://l2:9902/stats;csv',
  L3: 'http://l3:9903/stats;csv'
};
const backends = ['c1', 'c2', 'c3', 'c4'];

function parseCsvLine(line) {
  const values = [];
  let value = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"' && line[i + 1] === '"' && quoted) { value += '"'; i++; }
    else if (char === '"') quoted = !quoted;
    else if (char === ',' && !quoted) { values.push(value); value = ''; }
    else value += char;
  }
  values.push(value);
  return values;
}

async function getCsv(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(1800) });
  if (!response.ok) throw new Error(`stats endpoint returned ${response.status}`);
  const lines = (await response.text()).split(/\r?\n/).filter(Boolean);
  const headerIndex = lines.findIndex(line => line.startsWith('# pxname,') || line.startsWith('pxname,'));
  if (headerIndex < 0) throw new Error('HAProxy CSV header missing');
  const headers = parseCsvLine(lines[headerIndex].replace(/^#\s*/, ''));
  return lines.slice(headerIndex + 1).map(parseCsvLine).map(values =>
    Object.fromEntries(headers.map((key, index) => [key, values[index] ?? '']))
  );
}

async function state() {
  const tierResults = await Promise.all(Object.entries(tiers).map(async ([name, url]) => {
    try {
      const rows = await getCsv(url);
      const backends = rows.filter(row => row.svname === 'BACKEND' && row.pxname !== 'stats');
      const servers = rows.filter(row => row.svname && row.svname !== 'BACKEND' && row.svname !== 'FRONTEND' && row.pxname !== 'stats');
      return [name, { online: true, backends: backends.map(row => ({ name: row.pxname, requestsPerSecond: Number(row.req_rate) || 0 })), servers: servers.map(row => ({ name: row.svname, status: row.status, sessions: Number(row.scur) || 0 })) }];
    } catch (error) {
      return [name, { online: false, error: error.message, backends: [], servers: [] }];
    }
  }));
  const resourceResults = await Promise.all(backends.map(async name => {
    try {
      const [resourceResponse, metricsResponse] = await Promise.all([
        fetch(`http://${name}:3000/api/instance-stats`, { signal: AbortSignal.timeout(1800) }),
        fetch(`http://${name}:3000/api/metrics`, { signal: AbortSignal.timeout(1800) })
      ]);
      if (!resourceResponse.ok) throw new Error(`resource endpoint returned ${resourceResponse.status}`);
      if (!metricsResponse.ok) throw new Error(`metrics endpoint returned ${metricsResponse.status}`);
      const resources = await resourceResponse.json();
      const metrics = await metricsResponse.json();
      const failures = Object.entries(metrics.statuses || {}).reduce((counts, [status, amount]) => {
        const code = Number(status);
        if (code >= 500) counts.server += amount;
        else if (code >= 400) counts.client += amount;
        return counts;
      }, { client: 0, server: 0 });
      return [name, {
        online: true,
        ...resources,
        requestMetrics: {
          requestsPerSecond: metrics.requestsPerSecond,
          totalRequests: metrics.totalRequests,
          statuses: metrics.statuses,
          failures,
          latencyMs: metrics.latencyMs
        }
      }];
    } catch (error) {
      return [name, { online: false, error: error.message }];
    }
  }));
  return { sampledAt: new Date().toISOString(), thresholds: { l1: 100, l2: 50, l3: 150, windowSeconds: 10 }, tiers: Object.fromEntries(tierResults), backends: Object.fromEntries(resourceResults) };
}

const server = http.createServer(async (req, res) => {
  if (req.url === '/api/state') {
    try {
      const data = await state();
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(data));
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: error.message }));
    }
    return;
  }
  const file = path.join(__dirname, 'index.html');
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});

server.listen(3001, '0.0.0.0', () => console.log('A-2 live dashboard listening on :3001'));
