const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const metrics = require('./utils/metrics');
const config = require('./config/env');
const requestLogger = require('./middleware/requestLogger');
const errorHandler = require('./middleware/errorHandler');

const app = express();

// Identify which replica served the response; useful in the A-2 routing lab.
app.use((req, res, next) => {
    res.setHeader('X-Backend-Instance', process.env.INSTANCE_ID || require('node:os').hostname());
    next();
});
app.use((req, res, next) => {
    const startTime = process.hrtime.bigint();

    res.once('finish', () => {
        const latencyMs =
            Number(process.hrtime.bigint() - startTime) / 1e6;

        metrics.record(res.statusCode, latencyMs);
    });

    next();
});

app.set('trust proxy', config.trustProxy);

app.use(helmet());

app.use(
    cors({
        origin: process.env.CORS_ORIGIN || false
    })
);

app.use(
    express.json({
        limit: '32kb'
    })
);

app.use(cookieParser());

app.use(requestLogger);

app.use('/api', require('./routes'));

app.use(
    '/dashboard',
    express.static(
        require('node:path').join(__dirname, '../public')
    )
);

app.get('/', (req, res) => {
    res.redirect('/dashboard/');
});

app.use((req, res) => {
    res.status(404).json({
        error: 'Route not found'
    });
});

app.use(errorHandler);

module.exports = app;
