const db = require('../config/database');

exports.list = async (limit, offset) => {
    const [rows] = await db.execute(
        'SELECT id, name, description, price_cents, stock FROM products ORDER BY id LIMIT ? OFFSET ?',
        [limit, offset]
    );

    return rows;
};

exports.findByIds = async ids => {
    if (!ids.length) {
        return [];
    }

    const marks = ids.map(() => '?').join(',');

    const [rows] = await db.execute(
        `SELECT id, name, price_cents, stock FROM products WHERE id IN (${marks})`,
        ids
    );

    return rows;
};