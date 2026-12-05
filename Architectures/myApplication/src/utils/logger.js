const fs = require('node:fs');
const path = require('node:path');
const pino = require('pino');
const { logDir } = require('../config/env');
const createRotatingFileStream = require('./rotatingFileStream');
const dir = path.resolve(logDir);
fs.mkdirSync(dir, { recursive: true });
const streams = [
  { level: 'info', stream: process.stdout },
  { level: 'info', stream: createRotatingFileStream(path.join(dir, 'application.log')) }
];
module.exports = pino({ level: process.env.LOG_LEVEL || 'info', base: { service: 'ecommerce-api' }, redact: { paths: ['req.headers.authorization', 'password', 'password_hash'], censor: '[REDACTED]' } }, pino.multistream(streams));
