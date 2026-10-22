const config = require('../config/env');
const containerStats = require('./containerStats');

function evaluate() {
    const stats = containerStats.getStats();
    const cpuKnown = stats.cpuPercent !== null;
    const memoryKnown = stats.memoryPercent !== null;

    // Fail open if cgroup counters are unavailable, while the normal HTTP
    // health check continues to determine whether the backend is alive.
    if (!cpuKnown && !memoryKnown) {
        return { state: 'ready', weightPercent: 100, reason: 'resource metrics unavailable', stats };
    }

    const cpuPressure = cpuKnown ? stats.cpuPercent / config.haproxyCpuThresholdPercent : 0;
    const memoryPressure = memoryKnown ? stats.memoryPercent / config.haproxyMemoryThresholdPercent : 0;
    const pressure = Math.max(cpuPressure, memoryPressure);
    if (pressure >= 1) {
        return { state: 'drain', weightPercent: 0, reason: 'resource threshold reached', stats };
    }

    const weightPercent = Math.max(1, Math.round((1 - pressure) * 100));
    return { state: 'ready', weightPercent, reason: 'within resource thresholds', stats };
}

function responseLine() {
    const result = evaluate();
    if (result.state === 'drain') return 'drain 0%\n';
    return `ready ${result.weightPercent}%\n`;
}

module.exports = { evaluate, responseLine };
