const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const port = Number(process.env.MONITOR_PORT || 8080);
const backends = (process.env.BACKENDS || 'backend1,backend2,backend3,backend4')
    .split(',').map(name => name.trim()).filter(Boolean);
const publicDir = path.join(__dirname, 'public');

async function fetchBackend(name) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1800);
    try {
        const response = await fetch(`http://${name}:3000/api/instance-stats`, { signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
    } finally {
        clearTimeout(timer);
    }
}

const server = http.createServer(async (req, res) => {
    if (req.url === '/api/cluster-stats') {
        const results = await Promise.all(backends.map(async name => {
            try { return await fetchBackend(name); }
            catch (error) { return { instance: name, error: error.message }; }
        }));
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(JSON.stringify({ sampledAt: new Date().toISOString(), backends: results }));
    }

    const requested = req.url === '/' ? 'index.html' : req.url.slice(1).split('?')[0];
    const file = path.resolve(publicDir, requested);
    if (!file.startsWith(`${publicDir}${path.sep}`) && file !== path.join(publicDir, 'index.html')) {
        res.writeHead(403).end('Forbidden');
        return;
    }
    fs.readFile(file, (error, content) => {
        if (error) { res.writeHead(404).end('Not found'); return; }
        const type = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html';
        res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
        res.end(content);
    });
});

server.listen(port, '0.0.0.0', () => console.log(`Resource monitor listening on ${port}`));
