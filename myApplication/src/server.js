const app = require('./app');
const db = require('./config/database');
const logger = require('./utils/logger');

const { port, haproxyAgentPort } = require('./config/env');
const haproxyAgent = require('./utils/haproxyAgent');
const net = require('node:net');

let server;
let agentServer;

async function start() {
    await db.query('SELECT 1');

    server = app.listen(port, '0.0.0.0', () => {
        logger.info(
            {
                port,
                dashboard: `http://localhost:${port}/dashboard/`
            },
            'server listening'
        );
    });

    agentServer = net.createServer(socket => {
        socket.setTimeout(1500);
        socket.on('error', err => {
            // HAProxy may reset an agent-check socket after a poll. This is a
            // probe disconnect, not an application failure.
            if (!['ECONNRESET', 'EPIPE', 'ETIMEDOUT'].includes(err.code)) {
                logger.warn({ err }, 'HAProxy agent socket error');
            }
        });
        socket.on('data', () => {});
        socket.end(haproxyAgent.responseLine());
    });
    agentServer.listen(haproxyAgentPort, '0.0.0.0', () => {
        logger.info({ port: haproxyAgentPort }, 'HAProxy resource agent listening');
    });

    const shutdown = signal => {
        logger.info(
            { signal },
            'shutting down'
        );

        agentServer.close();
        server.close(async () => {
            await db.end();
            process.exit(0);
        });

        setTimeout(() => process.exit(1), 10000).unref();
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch(err => {
    logger.fatal(
        { err },
        'startup failed'
    );

    process.exit(1);
});
