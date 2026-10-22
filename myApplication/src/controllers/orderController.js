
const orders = require('../models/orderModel');

exports.create = async (req, res, next) => {
    try {
        const items = req.body.items;

        if (!Array.isArray(items) || items.length < 1 || items.length > 10) {
            return res.status(400).json({
                error: 'Order must contain 1–10 items'
            });
        }

        const seen = new Set();

        for (const item of items) {
            if (
                !item ||
                typeof item !== 'object' ||
                !Number.isInteger(Number(item.productId)) ||
                Number(item.productId) < 1 ||
                !Number.isInteger(Number(item.quantity)) ||
                Number(item.quantity) < 1 ||
                Number(item.quantity) > 20 ||
                seen.has(Number(item.productId))
            ) {
                return res.status(400).json({
                    error: 'Each item needs a unique productId and quantity from 1 to 20'
                });
            }

            seen.add(Number(item.productId));

            item.productId = Number(item.productId);
            item.quantity = Number(item.quantity);
        }

        res.status(201).json({
            order: await orders.create(req.user.sub, items)
        });
    } catch (e) {
        next(e);
    }
};

exports.list = async (req, res, next) => {
    try {
        res.json({
            orders: await orders.listForUser(req.user.sub)
        });
    } catch (e) {
        next(e);
    }
};
