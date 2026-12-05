'use strict';

// This is a separate process from the CPU-work server so health checks do not
// fail merely because the main Node.js event loop is busy.
const http = require('http');

const APP_NAME = process.env.APP_NAME || 'unknown';
const PORT = Number.parseInt(process.env.HEALTH_PORT || '3001', 10);

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' || req.url !== '/health') {
    res.writeHead(404);
    res.end();
    return;
  }

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ status: 'ok', container: APP_NAME }));
});

server.listen(PORT, '0.0.0.0');
server.on('error', error => {
  console.error(JSON.stringify({ event: 'health_server_error', message: error.message }));
  process.exitCode = 1;
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
