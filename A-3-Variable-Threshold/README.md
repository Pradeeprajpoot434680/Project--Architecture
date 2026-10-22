# Resource-aware HAProxy example

This Compose setup runs four named backend containers (`backend1` through `backend4`), one MySQL container, and HAProxy. HAProxy publishes the application on `http://localhost:3000`; its read-only stats page is bound to host loopback at <http://127.0.0.1:8404/>.

The live per-container visualization is at <http://127.0.0.1:8081/>. It shows CPU and memory use for all four backends, the fixed trigger-threshold marker, remaining headroom, and HAProxy weight/state. As usage rises toward a fixed threshold, headroom and HAProxy weight fall; when usage drops, they recover. The trigger threshold itself stays at the value configured in `.env`.

## Start it

```sh
cp .env.example .env
# Replace the three example secrets in .env.
docker compose up --build
```

The backend image is built from `../myApplication`. The Attack/load-test directory is not part of this image. MySQL is only reachable inside the Compose network. Logs are kept in separate named volumes for each backend; stdout remains available through `docker compose logs -f backend1 backend2 backend3 backend4 haproxy`.

## Per-container resource view

Each backend samples its own Linux cgroup CPU and memory counters:

- `GET /api/instance-stats` returns the instance hostname, CPU use as a percentage of its CPU quota, memory use as a percentage of its cgroup memory limit, the configured thresholds, and its current HAProxy state/weight.
- TCP port `9001` implements HAProxy's agent-check protocol. HAProxy polls each backend every 2 seconds. Below thresholds it advertises a weight that decreases as usage approaches a threshold. At or above either threshold it advertises `drain 0%`, so HAProxy stops assigning new requests to that backend. The regular `/api/health` check still handles process availability.
- HAProxy stats at `127.0.0.1:8404` show health and the dynamically adjusted server weights.
- The monitor service polls each backend's `/api/instance-stats` endpoint every two seconds and renders all four containers together.

Check one specific instance from the host with:

```sh
docker compose exec backend1 node -e "fetch('http://127.0.0.1:3000/api/instance-stats').then(r=>r.text()).then(console.log)"
```

## Change thresholds

Edit `.env`:

```dotenv
HAPROXY_CPU_THRESHOLD_PERCENT=75
HAPROXY_MEMORY_THRESHOLD_PERCENT=80
```

Thresholds are percentages from 1 to 100. Recreate the backends to apply changes:

```sh
docker compose up -d --force-recreate backend1 backend2 backend3 backend4
```

The thresholds control traffic weights; they do not change Docker's CPU or memory limits. The example assigns each backend 1 CPU and 512 MiB. If cgroup metrics are unavailable, the resource agent keeps the backend ready at full weight and the HTTP health check remains authoritative for liveness.

This is a lab example. Keep the HAProxy stats page on loopback and only trust forwarded client IPs from HAProxy, which overwrites `X-Forwarded-For` before forwarding requests.
