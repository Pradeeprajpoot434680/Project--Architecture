require('dotenv').config();

const config = {
    port: Number(process.env.PORT || 3000),

    trustProxy: Number(process.env.TRUST_PROXY || 0),

    mysql: {
        host: process.env.MYSQL_HOST || 'localhost',
        port: Number(process.env.MYSQL_PORT || 3306),
        database: process.env.MYSQL_DATABASE || 'shop',
        user: process.env.MYSQL_USER || 'shop',
        password: process.env.MYSQL_PASSWORD || ''
    },

    jwtSecret: process.env.JWT_SECRET || '',

    logDir: process.env.LOG_DIR || 'logs',

    resourceWorkMax: Number(
        process.env.RESOURCE_WORK_MAX || 200000
    ),

    haproxyAgentPort: Number(process.env.HAPROXY_AGENT_PORT || 9001),
    haproxyCpuThresholdPercent: Number(process.env.HAPROXY_CPU_THRESHOLD_PERCENT || 85),
    haproxyMemoryThresholdPercent: Number(process.env.HAPROXY_MEMORY_THRESHOLD_PERCENT || 90)
};

if (config.jwtSecret.length < 24) {
    throw new Error(
        'JWT_SECRET must be set to at least 24 characters'
    );
}

for (const [name, value] of [
    ['HAPROXY_CPU_THRESHOLD_PERCENT', config.haproxyCpuThresholdPercent],
    ['HAPROXY_MEMORY_THRESHOLD_PERCENT', config.haproxyMemoryThresholdPercent]
]) {
    if (!Number.isFinite(value) || value < 1 || value > 100) {
        throw new Error(`${name} must be a number from 1 to 100`);
    }
}

module.exports = config;
