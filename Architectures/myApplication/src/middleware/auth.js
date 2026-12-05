const jwt = require('jsonwebtoken');

const { jwtSecret } = require('../config/env');

module.exports = (req, res, next) => {
    const token = req
        .get('authorization')
        ?.replace(/^Bearer\s+/i, '');

    if (!token) {
        return res.status(401).json({
            error: 'Authentication required'
        });
    }

    try {
        req.user = jwt.verify(token, jwtSecret);
        next();
    } catch {
        return res.status(401).json({
            error: 'Invalid or expired token'
        });
    }
};