# A-1: Simple Round Robin

HAProxy 3.2 is the only public application entry point. It uses `balance roundrobin` to distribute requests across four healthy Node.js replicas, C1–C4. Each backend shares the MySQL database and is built from `../myApplication`.

## Start the stack

Run from this directory:

```sh
docker compose up --build -d
docker compose ps
```

- Shop/API through HAProxy: <http://localhost:8080>
- Live per-container dashboard: <http://localhost:3001>
- HAProxy stats page: <http://localhost:9999/stats> (credentials are in `haproxy/haproxy.cfg`)

The monitor is bound to host loopback and reads each backend's `/api/metrics` and `/api/instance-stats` endpoints over the private Compose network. CPU and memory are container cgroup readings. “Highest recent response” is the maximum duration among the backend's latest 1,000 completed requests; it resets as old samples roll out. HAProxy's stats page shows server health and connection/session counters. Both displays are observational and do not change round-robin routing.

## Request logs

Each backend writes structured JSON request logs to both stdout and its own host directory:

```text
logs/c1/application.log
logs/c2/application.log
logs/c3/application.log
logs/c4/application.log
```

Each application log is limited to 10 MiB with three rotated backups (`application.log.1` through `.3`). Docker's stdout logs are also capped at three 10 MiB files per service. Follow live backend output with:

```sh
docker compose logs -f c1 c2 c3 c4
```

Or tail an application log file with `tail -f logs/c1/application.log`. Each request entry includes the serving instance, request ID, method/path, status, duration, client IP, forwarded-for value, user agent, and request headers; credential headers are redacted.

## Stop

```sh
docker compose down
```

Database data is kept in the `mysql_data` volume. `docker compose down -v` also deletes that data.
