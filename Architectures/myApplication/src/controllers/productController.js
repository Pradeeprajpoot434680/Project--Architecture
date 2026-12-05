const products = require('../models/productModel');

exports.list = async (req, res, next) => {
    try {
        const limit = Math.min(
            50,
            Math.max(1, Number(req.query.limit) || 20)
        );

        const offset = Math.max(
            0,
            Number(req.query.offset) || 0
        );

        res.json({
            products: await products.list(limit, offset),
            limit,
            offset
        });
    } catch (e) {
        next(e);
    }
};

exports.resourceDemo = (req, res) => {
    const { resourceWorkMax } = require('../config/env');

    const requested = Number(req.query.work) || 10000;

    const iterations = Math.max(
        1,
        Math.min(resourceWorkMax, requested)
    );

    let accumulator = 0;

    for (let i = 1; i <= iterations; i++) {
        accumulator =
            (accumulator + Math.sqrt(i) * Math.sin(i)) % 100000;
    }

    res.json({
        message: 'Bounded CPU workload completed',
        iterations,
        result: Number(accumulator.toFixed(4))
    });
};