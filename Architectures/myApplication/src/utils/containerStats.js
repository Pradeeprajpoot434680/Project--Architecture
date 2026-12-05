const fs = require('node:fs');
const os = require('node:os');

let previousSample = null;
let latest = {
    sampledAt: null,
    cpuPercent: null,
    cpuLimitCores: null,
    memoryBytes: null,
    memoryLimitBytes: null,
    memoryPercent: null
};

function readText(file) {
    try {
        return fs.readFileSync(file, 'utf8').trim();
    } catch {
        return null;
    }
}

function readRaw() {
    const cpuMax = readText('/sys/fs/cgroup/cpu.max');
    const cpuStat = readText('/sys/fs/cgroup/cpu.stat');
    const memoryCurrent = readText('/sys/fs/cgroup/memory.current');
    const memoryMax = readText('/sys/fs/cgroup/memory.max');

    if (cpuMax && cpuStat && memoryCurrent && memoryMax) {
        const [quotaText, periodText] = cpuMax.split(/\s+/);
        const usageText = cpuStat.match(/^usage_usec\s+(\d+)$/m)?.[1];
        const quota = quotaText === 'max' ? null : Number(quotaText);
        const period = Number(periodText);
        return {
            cpuUsageUsec: usageText ? Number(usageText) : null,
            cpuLimitCores: quota && period ? quota / period : os.cpus().length,
            memoryBytes: Number(memoryCurrent),
            memoryLimitBytes: memoryMax === 'max' ? null : Number(memoryMax)
        };
    }

    const quotaText = readText('/sys/fs/cgroup/cpu/cpu.cfs_quota_us');
    const periodText = readText('/sys/fs/cgroup/cpu/cpu.cfs_period_us');
    const cpuUsageText = readText('/sys/fs/cgroup/cpuacct/cpuacct.usage');
    const memoryText = readText('/sys/fs/cgroup/memory/memory.usage_in_bytes');
    const memoryLimitText = readText('/sys/fs/cgroup/memory/memory.limit_in_bytes');
    const quota = quotaText === null ? NaN : Number(quotaText);
    const period = periodText === null ? NaN : Number(periodText);
    const cpuUsageNs = cpuUsageText === null ? NaN : Number(cpuUsageText);
    const memoryBytes = memoryText === null ? NaN : Number(memoryText);
    const memoryLimit = memoryLimitText === null ? NaN : Number(memoryLimitText);
    const validMemoryLimit = Number.isFinite(memoryLimit) && memoryLimit < 2 ** 60;
    return {
        cpuUsageUsec: Number.isFinite(cpuUsageNs) ? cpuUsageNs / 1000 : null,
        cpuLimitCores: quota > 0 && period > 0 ? quota / period : os.cpus().length,
        memoryBytes: Number.isFinite(memoryBytes) ? memoryBytes : null,
        memoryLimitBytes: validMemoryLimit ? memoryLimit : null
    };
}

function sample() {
    const raw = readRaw();
    const now = process.hrtime.bigint();
    let cpuPercent = null;
    if (previousSample && raw.cpuUsageUsec !== null && previousSample.cpuUsageUsec !== null) {
        const elapsedUsec = Number(now - previousSample.at) / 1000;
        const usedUsec = raw.cpuUsageUsec - previousSample.cpuUsageUsec;
        if (elapsedUsec > 0 && raw.cpuLimitCores > 0) {
            cpuPercent = Math.max(0, Math.min(100, (usedUsec / elapsedUsec / raw.cpuLimitCores) * 100));
        }
    }
    previousSample = { ...raw, at: now };
    latest = {
        sampledAt: new Date().toISOString(),
        cpuPercent: cpuPercent === null ? null : Number(cpuPercent.toFixed(1)),
        cpuLimitCores: raw.cpuLimitCores,
        memoryBytes: raw.memoryBytes,
        memoryLimitBytes: raw.memoryLimitBytes,
        memoryPercent: raw.memoryBytes !== null && raw.memoryLimitBytes
            ? Number((raw.memoryBytes / raw.memoryLimitBytes * 100).toFixed(1))
            : null
    };
}

sample();
const sampler = setInterval(sample, 1000);
sampler.unref();

function getStats() {
    return { ...latest };
}

module.exports = { getStats };
