# Ecommerce Load Lab

A small Node.js + Express + MySQL ecommerce API with structured request logs and a live observability dashboard. It is intended for **controlled load testing on systems you own or have permission to test**. Request-rate classification and routing are handled by HAProxy; the CPU workload endpoint is explicitly capped.

## Run with Docker

```sh
cp .env.example .env
# Set JWT_SECRET to a random value of at least 24 characters and change local DB passwords.
docker compose up --build
```

Compose builds the backend image from `Dockerfile` (Node.js 24 LTS) and runs it as the `backend` service. To build only that image, run `docker compose build backend`; to inspect service state, run `docker compose ps`.

- Dashboard: <http://localhost:3000/dashboard/>
- Health: <http://localhost:3000/api/health>
- Products: <http://localhost:3000/api/products>
- API and DB logs: `./logs/application.log` and `docker compose logs -f backend db`
- Container CPU/memory: `docker stats`

## Bounded local route probe

The load script is kept outside the backend source and image in `Attack/load-test.js`. Run `npm run load:local` from this project directory to send up to 100 requests per read route at concurrency up to 5. It also creates one temporary test account, exercises signup/login, and submits one order so the write path is covered without draining stock. It targets localhost by default and reports status counts and p95 latency. Each route batch sends a different RFC 5737 documentation IP in `X-Forwarded-For`; HAProxy's local test frontend uses those simulated addresses for rate classification and routing.

The backend has no application-level request rate limiter. The forwarded addresses in the local test script are for simulation only. In a deployed setup, accept client IP forwarding only from a trusted proxy that overwrites client-supplied forwarding headers.

MySQL data persists in the `mysql_data` volume. The SQL seed runs only when MySQL initializes an empty data directory.

## Routes

| Method | Route | Access | Purpose |
|---|---|---|---|
| GET | `/api/health` | Public | Lightweight health check |
| GET | `/api/products` | Public | Paginated product listing (`limit` max 50) |
| GET | `/api/resource-demo?work=10000` | Public | Bounded CPU demonstration (`RESOURCE_WORK_MAX`) |
| POST | `/api/auth/signup` | Public | Create account and return a two-hour bearer token |
| POST | `/api/auth/login` | Public | Verify credentials and return token |
| GET | `/api/profile` | Bearer token | Current user profile |
| POST | `/api/orders` | Bearer token | Transactional order creation and stock update |
| GET | `/api/orders` | Bearer token | Current user's recent orders |
| GET | `/api/metrics` | Public | Aggregate process and request metrics for dashboard |
| GET | `/api/instance-stats` | Public | This container's cgroup CPU/memory usage and HAProxy weight decision |

Use `Authorization: Bearer <token>` on protected routes. Signup accepts `name`, `email`, and a 10–72 character password. Creating an order accepts `{"items":[{"productId":1,"quantity":2}]}`.

## Logs and dashboard

Every request log contains timestamp, generated request ID, method, URL, response status, duration, client IP, forwarded-for value, user agent, and all request headers. Authorization and cookie headers are masked. Logs are emitted as JSON to stdout and appended to `logs/application.log`. The dashboard reads aggregate operational metrics from the public `/api/metrics` route. Keep this demo behind a trusted network or add authentication before exposing it publicly.

## Configuration

See `.env.example`. Express uses `req.ip` for request logging; it resolves the address from `X-Forwarded-For` when proxy trust is enabled. The example sets `TRUST_PROXY=1` for the local lab. This trusts the immediate peer to supply the header, so only expose the backend through a trusted proxy that sets the header. Use `TRUST_PROXY=0` unless a trusted proxy overwrites/sets the header, or configure the exact trusted proxy hop count. `RESOURCE_WORK_MAX` caps the CPU demo. Keep secrets out of source control.

The process dashboard reports Node process CPU and memory. Use `docker stats` for the container's actual CPU/memory limits and usage. Compose builds the backend from `Dockerfile`; the `Attack/` directory is not copied into the backend image.

The `/api/instance-stats` endpoint and TCP resource-agent port are used by the resource-aware HAProxy example in `../A-3-Variable-Threshold/`.
