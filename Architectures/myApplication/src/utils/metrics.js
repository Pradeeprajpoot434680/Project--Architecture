const os = require('node:os');

const startedAt = Date.now();

let previousCpuUsage = process.cpuUsage();
let previousCpuTime = process.hrtime.bigint();
let previousSnapshotAt = Date.now();

let cpuPercent = 0;

const MAX_LATENCY_SAMPLES = 1000;

const counters = {
    totalRequests: 0,
    intervalRequests: 0,
    statuses: {},
    latencies: []
};

// Record a completed HTTP request.
function record(statusCode, latencyMs) {
    counters.totalRequests++;
    counters.intervalRequests++;

    counters.statuses[statusCode] =
        (counters.statuses[statusCode] || 0) + 1;

    counters.latencies.push(Math.max(0, latencyMs));

    // Retain only the latest 1000 latency measurements.
    if (counters.latencies.length > MAX_LATENCY_SAMPLES) {
        counters.latencies.shift();
    }
}

// Calculate a percentile from sorted latency samples.
function percentile(sorted, p) {
    if (sorted.length === 0) {
        return 0;
    }

    const index = Math.max(
        0,
        Math.ceil(p * sorted.length) - 1
    );

    return Number(sorted[index].toFixed(2));
}

function snapshot() {
    const now = Date.now();

    // CPU usage since the previous snapshot.
    const currentCpuUsage = process.cpuUsage();

    const elapsedMs =
        Number(process.hrtime.bigint() - previousCpuTime) / 1e6;

    const cpuTimeUs =
        (currentCpuUsage.user - previousCpuUsage.user) +
        (currentCpuUsage.system - previousCpuUsage.system);

    // Percentage of one logical CPU core, capped at 100%.
    cpuPercent = elapsedMs > 0
        ? Math.min(100, (cpuTimeUs / (elapsedMs * 1000)) * 100)
        : 0;

    previousCpuUsage = currentCpuUsage;
    previousCpuTime = process.hrtime.bigint();

    // Requests per second since the previous snapshot.
    const elapsedSeconds = Math.max(
        (now - previousSnapshotAt) / 1000,
        0.001
    );

    const intervalRequests = counters.intervalRequests;

    counters.intervalRequests = 0;
    previousSnapshotAt = now;

    const requestsPerSecond =
        intervalRequests / elapsedSeconds;

    // Calculate latency statistics.
    const sortedLatencies = [...counters.latencies].sort(
        (a, b) => a - b
    );

    const sampleSize = sortedLatencies.length;

    const averageLatency = sampleSize
        ? sortedLatencies.reduce((sum, value) => sum + value, 0)
            / sampleSize
        : 0;

    // Process memory.
    const memory = process.memoryUsage();

    // System information.
    const loadAverage = os.loadavg();

    return {
        timestamp: new Date(now).toISOString(),

        // 1. Total requests since startup.
        totalRequests: counters.totalRequests,

        // 2. Requests per second since the previous snapshot.
        requestsPerSecond: Number(requestsPerSecond.toFixed(2)),

        // 3. HTTP status-code distribution.
        statusCodes: { ...counters.statuses },

        // 4. Latency of the latest 1000 requests, at most.
        latencyMs: {
            p50: percentile(sortedLatencies, 0.50),
            p95: percentile(sortedLatencies, 0.95),

            maxRecent: sampleSize
                ? Number(sortedLatencies[sampleSize - 1].toFixed(2))
                : 0,

            average: Number(averageLatency.toFixed(2)),
            sampleSize
        },

        // 5. Node.js process CPU usage.
        cpu: {
            usagePercent: Number(cpuPercent.toFixed(2))
        },

        // 6. Node.js process memory usage.
        memory: {
            rssMb: Number((memory.rss / 1048576).toFixed(2)),
            heapUsedMb: Number((memory.heapUsed / 1048576).toFixed(2)),
            heapTotalMb: Number((memory.heapTotal / 1048576).toFixed(2)),
            externalMb: Number((memory.external / 1048576).toFixed(2))
        },

        // 7. Operating-system load.
        system: {
            load1: Number(loadAverage[0].toFixed(2)),
            cores: os.cpus().length
        },

        // 8. Application uptime.
        uptimeSeconds: Math.floor((now - startedAt) / 1000)
    };
}

module.exports = {
    record,
    snapshot
};
