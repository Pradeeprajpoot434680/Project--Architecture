const db = require('../config/database');

exports.create = async (userId, items) => {
    const conn = await db.getConnection();

    try {
        await conn.beginTransaction();

        let total = 0;

        for (const item of items) {
            const [rows] = await conn.execute(
                'SELECT id, price_cents, stock FROM products WHERE id = ? FOR UPDATE',
                [item.productId]
            );

            if (!rows.length || rows[0].stock < item.quantity) {
                const e = new Error(
                    'Product unavailable or insufficient stock'
                );

                e.status = 409;
                throw e;
            }

            const row = rows[0];

            total += row.price_cents * item.quantity;

            await conn.execute(
                'UPDATE products SET stock = stock - ? WHERE id = ?',
                [item.quantity, item.productId]
            );
        }

        const [created] = await conn.execute(
            'INSERT INTO orders (user_id, total_cents) VALUES (?, ?)',
            [userId, total]
        );

        for (const item of items) {
            const [p] = await conn.execute(
                'SELECT price_cents FROM products WHERE id = ?',
                [item.productId]
            );

            await conn.execute(
                `INSERT INTO order_items
                (order_id, product_id, quantity, unit_price_cents)
                VALUES (?, ?, ?, ?)`,
                [
                    created.insertId,
                    item.productId,
                    item.quantity,
                    p[0].price_cents
                ]
            );
        }

        await conn.commit();

        return {
            id: created.insertId,
            totalCents: total,
            status: 'pending'
        };
    } catch (e) {
        await conn.rollback();
        throw e;
    } finally {
        conn.release();
    }
};

exports.listForUser = async userId => {
    const [rows] = await db.execute(
        `SELECT id, total_cents, status, created_at
        FROM orders
        WHERE user_id = ?
        ORDER BY created_at DESC
        LIMIT 50`,
        [userId]
    );

    return rows;
};