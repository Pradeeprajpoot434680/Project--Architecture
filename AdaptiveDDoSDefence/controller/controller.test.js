'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adaptive-controller-'));
process.env.STATE_DIR = stateDir;

const controller = require('./controller');

function metrics(c1 = 0, c2 = 0, c3 = 0, c4 = 0) {
  return {
    c1: { quotaCpuPercent: c1 },
    c2: { quotaCpuPercent: c2 },
    c3: { quotaCpuPercent: c3 },
    c4: { quotaCpuPercent: c4 }
  };
}

function proposal(current, cpu) {
  return controller.proposeThresholds(current, metrics(...cpu), 0);
}

let result = proposal({ t1: 190, t2: 300, t3: 350 }, [79, 80, 80]);
assert.deepEqual(result.proposal, { t1: 191, t2: 300, t3: 350 });
assert.equal(result.decisions.t1.condition, 'CPU_LOW');

result = proposal({ t1: 190, t2: 300, t3: 350 }, [80, 80, 80]);
assert.deepEqual(result.proposal, { t1: 190, t2: 300, t3: 350 });
assert.equal(result.decisions.t1.condition, 'CPU_NORMAL');
assert.equal(result.decisions.t2.condition, 'CPU_NORMAL');
assert.equal(result.decisions.t3.condition, 'CPU_NORMAL');

result = proposal({ t1: 190, t2: 300, t3: 350 }, [81, 85, 99]);
assert.deepEqual(result.proposal, { t1: 189, t2: 299, t3: 349 });
assert.equal(result.decisions.t1.condition, 'CPU_HIGH');

assert.deepEqual(
  controller.repairThresholds({ t1: 8, t2: 15, t3: 305 }).thresholds,
  { t1: 10, t2: 15, t3: 305 }
);
assert.deepEqual(
  controller.repairThresholds({ t1: 10, t2: 12, t3: 20 }).thresholds,
  { t1: 10, t2: 15, t3: 20 }
);
assert.equal(controller.repairThresholds({ t1: 10, t2: 15, t3: 20 }).thresholds.t2 - 10 >= 5, true);

result = proposal({ t1: 10, t2: 100, t3: 150 }, [81, 0, 0]);
const repaired = controller.repairThresholds(result.proposal);
assert.deepEqual(repaired.thresholds, { t1: 10, t2: 101, t3: 151 });

result = proposal({ t1: 190, t2: 300, t3: 350 }, [0, 0, 0]);
assert.deepEqual(controller.repairThresholds(result.proposal).thresholds, { t1: 191, t2: 301, t3: 351 });

const invalid = controller.normalizeMetrics({ c1: { dockerCpuPercent: NaN }, c2: {}, c3: null, c4: { dockerCpuPercent: 10 } });
assert.equal(invalid.c1.error, 'no-readable-stats');
assert.equal(invalid.c2.error, 'no-readable-stats');
assert.equal(invalid.c3.error, 'no-readable-stats');
assert.equal(invalid.c4.quotaCpuPercent, 20);

const target = path.join(stateDir, 'thresholds.txt');
assert.equal(controller.writeThresholdsAtomic({ t1: 190, t2: 300, t3: 350 }), true);
assert.equal(fs.readFileSync(target, 'utf8'), '190 300 350\n');
assert.equal(controller.writeThresholdsAtomic({ t1: 190, t2: 300, t3: 350 }), false);
assert.equal(fs.existsSync(path.join(stateDir, 'thresholds.tmp')), false);

fs.rmSync(stateDir, { recursive: true, force: true });
console.log('controller tests passed');
