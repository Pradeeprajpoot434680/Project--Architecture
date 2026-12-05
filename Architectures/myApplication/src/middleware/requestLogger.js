const logger = require('../utils/logger');
const metrics = require('../utils/metrics');

module.exports = (req, res, next) => {
    const start = process.hrtime.bigint();

    req.requestId =
        req.get('x-request-id') ||
        require('node:crypto').randomUUID();

    res.setHeader('X-Request-Id', req.requestId);

    res.on('finish', () => {
        const durationMs =
            Number(process.hrtime.bigint() - start) / 1e6;

        const headers = Object.fromEntries(
            Object.entries(req.headers).map(([name, value]) => [
                name,
                /^(authorization|cookie|set-cookie|proxy-authorization)$/i.test(name)
                    ? '[REDACTED]'
                    : value
            ])
        );

        const entry = {
            instance: process.env.INSTANCE_ID || require('node:os').hostname(),
            requestId: req.requestId,
            method: req.method,
            path: req.originalUrl,
            status: res.statusCode,
            durationMs: Number(durationMs.toFixed(2)),
            ip: req.ip,
            forwardedFor: req.get('x-forwarded-for'),
            userAgent: req.get('user-agent'),
            headers
        };

        logger.info(
            { request: entry },
            'http request'
        );

        // Dashboard polls these endpoints; don't let its own telemetry
        // requests inflate the application request-rate counters.
        if (!['/api/metrics', '/api/instance-stats'].includes(req.path)) {
            metrics.record(res.statusCode, durationMs);
        }
    });

    next();
};
