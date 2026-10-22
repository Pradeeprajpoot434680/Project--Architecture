const mysql = require('mysql2/promise');

const { mysql: settings } = require('./env');

const pool = mysql.createPool({
    ...settings,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 50,
    enableKeepAlive: true,
    decimalNumbers: true
});

module.exports = pool;