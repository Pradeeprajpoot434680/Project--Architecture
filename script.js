const crypto = require('node:crypto');
const os = require('node:os');

// ==================================================
// CONFIGURATION
// ==================================================

const BASE_URL = (
    process.env.BASE_URL || 'http://localhost:8080'
).replace(/\/+$/, '');

const API_PREFIX = '/api';

// Number of simulated client identities.
const CLIENT_COUNT = 150;

// Randomly select total requests between 1 and 200.
const MIN_REQUESTS = 200;
const MAX_REQUESTS = 1000;

// Maximum simultaneous requests.
const CONCURRENCY = 5;

// Delay between requests from a worker.
const MIN_DELAY_MS = 50;
const MAX_DELAY_MS = 250;

// Set this to an existing product ID in your database.
const PRODUCT_ID = Number(process.env.PRODUCT_ID || 1);

// ==================================================
// SIMULATED CLIENT IP ADDRESSES
// ==================================================

// Use documentation-only addresses for lab testing.
// These are header identities, NOT real source IPs.
const clientIPs = Array.from(
    { length: CLIENT_COUNT },
    (_, i) => `192.0.2.${i + 1}`
);

// ==================================================
// TEST DATA
// ==================================================

const runId = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

const clients = clientIPs.map((ip, index) => ({
    id: index + 1,
    ip,
    email: `loadtest-${runId}-${index + 1}@example.com`,
    password: `LabTest-${crypto.randomBytes(12).toString('hex')}`,
    token: null
}));

// ==================================================
// METRICS
// ==================================================

const stats = {
    total: 0,
    succeeded: 0,
    failed: 0,
    statusCodes: {},
    endpoints: {},
    latencies: [],
    errors: [],
    instances: {}
};

// ==================================================
// HELPERS
// ==================================================

function randomInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

function randomItem(items) {
    return items[randomInt(0, items.length - 1)];
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function randomClient() {
    return randomItem(clients);
}

// ==================================================
// HTTP REQUEST FUNCTION
// ==================================================

async function request(client, method, path, body = null) {
    const started = performance.now();

    const headers = {
        'Content-Type': 'application/json',

        // Simulated client identity.
        'X-Lab-Client-IP': client.ip,

        // Only meaningful for IP-aware proxy configurations
        // that explicitly trust and use this header.
        'X-Forwarded-For': client.ip
    };

    if (client.token) {
        headers.Authorization = `Bearer ${client.token}`;
    }

    const options = {
        method,
        headers,
        signal: AbortSignal.timeout(10000)
    };

    if (body !== null) {
        options.body = JSON.stringify(body);
    }

    let status = 0;
    let responseBody = null;
    let error = null;

    try {
        const response = await fetch(
            `${BASE_URL}${API_PREFIX}${path}`,
            options
        );

        status = response.status;

        const text = await response.text();

        try {
            responseBody = text ? JSON.parse(text) : null;
        } catch {
            responseBody = text;
        }

        if (!response.ok) {
            error = `HTTP ${status}`;
        }
    } catch (err) {
        error = err.message;
    }

    const latencyMs = Number(
        (performance.now() - started).toFixed(2)
    );

    // Count actual HTTP responses separately from network failures.
    stats.total++;

    if (status !== 0) {
        stats.statusCodes[status] =
            (stats.statusCodes[status] || 0) + 1;
    }

    if (error) {
        stats.failed++;

        if (stats.errors.length < 50) {
            stats.errors.push({
                clientIP: client.ip,
                method,
                path,
                status,
                error
            });
        }
    } else {
        stats.succeeded++;
    }

    stats.latencies.push(latencyMs);

    const endpointKey = `${method} ${path.split('?')[0]}`;

    if (!stats.endpoints[endpointKey]) {
        stats.endpoints[endpointKey] = {
            requests: 0,
            succeeded: 0,
            failed: 0
        };
    }

    stats.endpoints[endpointKey].requests++;

    if (error) {
        stats.endpoints[endpointKey].failed++;
    } else {
        stats.endpoints[endpointKey].succeeded++;
    }

    // If your API returns the instance name, count it.
    if (responseBody && typeof responseBody === 'object') {
        const instance =
            responseBody.instance ||
            responseBody.hostname;

        if (instance) {
            stats.instances[instance] =
                (stats.instances[instance] || 0) + 1;
        }
    }

    console.log(
        `[${client.ip}] ${method} ${path} ` +
        `-> ${status || 'NETWORK ERROR'} (${latencyMs} ms)`
    );

    return {
        status,
        body: responseBody,
        latencyMs,
        error
    };
}

// ==================================================
// AUTHENTICATION SETUP
// ==================================================

async function signup(client) {
    const result = await request(
        client,
        'POST',
        '/auth/signup',
        {
            name: `Load Test User ${client.id}`,
            email: client.email,
            password: client.password
        }
    );

    if (
        result.status === 201 &&
        result.body &&
        result.body.token
    ) {
        client.token = result.body.token;
        return true;
    }

    return false;
}

async function login(client) {
    const result = await request(
        client,
        'POST',
        '/auth/login',
        {
            email: client.email,
            password: client.password
        }
    );

    if (
        result.status === 200 &&
        result.body &&
        result.body.token
    ) {
        client.token = result.body.token;
        return true;
    }

    return false;
}

async function initializeClient(client) {
    // Create an account for this virtual client.
    const created = await signup(client);

    // If the account already exists, attempt to log in.
    if (!created) {
        await login(client);
    }
}

// ==================================================
// RANDOM API ENDPOINTS
// ==================================================

async function randomRequest() {
    const client = randomClient();

    const endpoints = [
        async () => {
            return request(client, 'GET', '/health');
        },

        async () => {
            const limit = randomInt(1, 50);
            const offset = randomInt(0, 100);

            return request(
                client,
                'GET',
                `/products?limit=${limit}&offset=${offset}`
            );
        },

        async () => {
            // Bounded CPU workload.
            const work = randomInt(1000, 200000);

            return request(
                client,
                'GET',
                `/resource-demo?work=${work}`
            );
        },

        async () => {
            // Signup creates a new account.
            const email =
                `extra-${runId}-${crypto.randomBytes(8).toString('hex')}@example.com`;

            return request(
                client,
                'POST',
                '/auth/signup',
                {
                    name: 'Random Load Test User',
                    email,
                    password: `Test-${crypto.randomBytes(12).toString('hex')}`
                }
            );
        },

        async () => {
            // Login using the selected virtual client's credentials.
            const loggedIn = await login(client);

            if (!loggedIn) {
                return {
                    status: 0,
                    error: 'Login failed; cannot continue this operation'
                };
            }

            return {
                status: 200,
                body: { message: 'Login successful' }
            };
        },

        async () => {
            if (!client.token) {
                const loggedIn = await login(client);

                if (!loggedIn) {
                    return {
                        status: 0,
                        error: 'Authentication unavailable'
                    };
                }
            }

            return request(client, 'GET', '/profile');
        },

        async () => {
            if (!client.token) {
                const loggedIn = await login(client);

                if (!loggedIn) {
                    return {
                        status: 0,
                        error: 'Authentication unavailable'
                    };
                }
            }

            return request(client, 'GET', '/orders');
        },

        async () => {
            if (!client.token) {
                const loggedIn = await login(client);

                if (!loggedIn) {
                    return {
                        status: 0,
                        error: 'Authentication unavailable'
                    };
                }
            }

            return request(
                client,
                'POST',
                '/orders',
                {
                    items: [
                        {
                            productId: PRODUCT_ID,
                            quantity: randomInt(1, 5)
                        }
                    ]
                }
            );
        },

        async () => {
            return request(client, 'GET', '/metrics');
        },

        async () => {
            return request(client, 'GET', '/instance-stats');
        }
    ];

    return randomItem(endpoints)();
}

// ==================================================
// SUMMARY
// ==================================================

function percentile(sorted, p) {
    if (!sorted.length) {
        return 0;
    }

    const index = Math.min(
        sorted.length - 1,
        Math.ceil(p * sorted.length) - 1
    );

    return Number(sorted[index].toFixed(2));
}

function printSummary(startedAt) {
    const elapsedSeconds = (Date.now() - startedAt) / 1000;

    const sorted = [...stats.latencies].sort((a, b) => a - b);

    const avg = sorted.length
        ? sorted.reduce((sum, value) => sum + value, 0) / sorted.length
        : 0;

    console.log('\n======================================');
    console.log('           LOAD TEST SUMMARY');
    console.log('======================================');

    console.log(`Target:             ${BASE_URL}`);
    console.log(`Simulated clients:  ${CLIENT_COUNT}`);
    console.log(`Total requests:     ${stats.total}`);
    console.log(`Successful:         ${stats.succeeded}`);
    console.log(`Failed:             ${stats.failed}`);
    console.log(`Duration:           ${elapsedSeconds.toFixed(2)} seconds`);

    console.log(
        `Average RPS:        ${
            elapsedSeconds > 0
                ? (stats.total / elapsedSeconds).toFixed(2)
                : '0.00'
        }`
    );

    console.log('\nHTTP status codes:');
    console.log(JSON.stringify(stats.statusCodes, null, 2));

    console.log('\nEndpoint statistics:');
    console.log(JSON.stringify(stats.endpoints, null, 2));

    console.log('\nResponse latency (ms):');
    console.log(JSON.stringify({
        p50: percentile(sorted, 0.50),
        p95: percentile(sorted, 0.95),
        max: sorted.length ? sorted[sorted.length - 1] : 0,
        average: Number(avg.toFixed(2))
    }, null, 2));

    console.log('\nObserved instance identifiers:');
    console.log(JSON.stringify(stats.instances, null, 2));

    if (stats.errors.length) {
        console.log('\nSample errors:');
        console.log(JSON.stringify(stats.errors, null, 2));
    }

    console.log('\n======================================');
}

// ==================================================
// MAIN
// ==================================================

async function main() {
    const startedAt = Date.now();

    // Randomly choose between 1 and 200 traffic requests.
    const totalRequests = randomInt(
        MIN_REQUESTS,
        MAX_REQUESTS
    );

    console.log('Starting backend load test');
    console.log(`Target: ${BASE_URL}`);
    console.log(`Simulated IP identities: ${CLIENT_COUNT}`);
    console.log(`Random traffic requests: ${totalRequests}`);
    console.log(`Concurrency: ${CONCURRENCY}`);

    // Create virtual users first so authenticated endpoints can run.
    // This adds up to 150 signup requests before the random traffic.
    console.log('\nInitializing virtual users...');

    for (let i = 0; i < clients.length; i += CONCURRENCY) {
        const batch = clients.slice(i, i + CONCURRENCY);

        await Promise.all(
            batch.map(initializeClient)
        );
    }

    console.log('\nSending randomized traffic...');

    let nextRequest = 0;

    async function worker() {
        while (nextRequest < totalRequests) {
            nextRequest++;

            try {
                await randomRequest();
            } catch (err) {
                console.error('Unexpected request error:', err.message);
            }

            await sleep(randomInt(MIN_DELAY_MS, MAX_DELAY_MS));
        }
    }

    const workers = Array.from(
        { length: Math.min(CONCURRENCY, totalRequests) },
        () => worker()
    );

    await Promise.all(workers);

    printSummary(startedAt);
}

main().catch(err => {
    console.error('Load test failed:', err);
    process.exitCode = 1;
});
