const express = require('express');

const auth = require('../middleware/auth');

const authController = require('../controllers/authController');
const productController = require('../controllers/productController');
const orderController = require('../controllers/orderController');

const router = express.Router();

router.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        time: new Date().toISOString()
    });
});

router.get('/products', productController.list);

router.get('/resource-demo', productController.resourceDemo);

router.post('/auth/signup', authController.signup);

router.post('/auth/login', authController.login);

router.get('/profile', auth, authController.profile);

router.post('/orders', auth, orderController.create);

router.get('/orders', auth, orderController.list);

router.get('/metrics', (req, res) => {
    res.json(require('../utils/metrics').snapshot());
});

router.get('/instance-stats', (req, res) => {
    const config = require('../config/env');
    const agent = require('../utils/haproxyAgent').evaluate();
    res.json({
        instance: require('node:os').hostname(),
        sampledAt: agent.stats.sampledAt,
        cpu: {
            usagePercent: agent.stats.cpuPercent,
            limitCores: agent.stats.cpuLimitCores,
            drainThresholdPercent: config.haproxyCpuThresholdPercent
        },
        memory: {
            usageBytes: agent.stats.memoryBytes,
            limitBytes: agent.stats.memoryLimitBytes,
            usagePercent: agent.stats.memoryPercent,
            drainThresholdPercent: config.haproxyMemoryThresholdPercent
        },
        loadBalancer: {
            state: agent.state,
            weightPercent: agent.weightPercent,
            reason: agent.reason
        }
    });
});

module.exports = router;
