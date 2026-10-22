const db = require('../config/database');

exports.findByEmail = async email => {
    const [rows] = await db.execute(
        'SELECT id, name, email, password_hash FROM users WHERE email = ? LIMIT 1',
        [email]
    );

    return rows[0] || null;
};

exports.findPublicById = async id => {
    const [rows] = await db.execute(
        'SELECT id, name, email, created_at FROM users WHERE id = ?',
        [id]
    );

    return rows[0] || null;
};

exports.create = async (name, email, passwordHash) => {
    const [r] = await db.execute(
        'INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)',
        [name, email, passwordHash]
    );

    return exports.findPublicById(r.insertId);
};