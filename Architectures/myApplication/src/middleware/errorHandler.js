const logger = require('../utils/logger');

module.exports = (err, req, res, next) => {
    logger.error(
        {
            err,
            requestId: req.requestId
        },
        'request failed'
    );

    const status = err.status || 500;

    res.status(status).json({
        error: status === 500
            ? 'Internal server error'
            : err.message,
        requestId: req.requestId
    });
};