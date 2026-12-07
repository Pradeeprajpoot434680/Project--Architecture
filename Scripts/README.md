# Validation and architecture comparison scripts

These Node.js scripts send controlled HTTP traffic to an architecture you run
locally, collect response time, status, failure, and backend distribution, and
save a JSON report under `Scripts/results/`.

- `compare.js` sends a bounded, repeatable workload to the selected architecture.
  Use `--per-ip` to choose how many requests each simulated source IP sends
  before the script changes to another IP. Run it once per architecture.
- `genuine-users.js` models users with a random 1–5 requests per unique
  simulated IP. It uses `203.0.0.0/16`, separate from `compare.js`'s
  `198.51.0.0/16`, and records its own JSON results.

All scripts default to `http://127.0.0.1:8080` and refuse non-loopback URLs.
The `X-Forwarded-For` addresses are documentation-range simulated IPs; they do
not change the machine's network address. Multi-level routing uses this header
for its local experiment. Only run these scripts against systems you own.

## Examples

Comparison: bring up each stack in turn on port 8080, then use identical
arguments for each run:

```sh
node Scripts/compare.js --architecture adaptive --count 500 --per-ip 10 --concurrency 10 --work-ms 100
node Scripts/compare.js --architecture AdaptiveDDoSDefence --count 500 --per-ip 10 --concurrency 10 --work-ms 100
node Scripts/compare.js --architecture MultiLevelDefence --count 500 --per-ip 10 --concurrency 10 --work-ms 100
node Scripts/compare.js --architecture round-robin --count 500 --per-ip 10 --concurrency 10 --work-ms 100
```

Each run gets a unique JSON report. Compare successful/failed counts, HTTP
status codes, p50/p95/max latency, throughput, and backend distribution.
For a fair comparison, keep work duration, request pattern, concurrency, and
container startup state the same for each run. The three architecture results
are deliberately not run concurrently because all use the same local port.

## Run the load and genuine-user traffic together

Start one architecture on localhost port 8080. In terminal 1, start the
controlled comparison load; in terminal 2, start genuine users. The address
ranges are different, so the two generators do not share simulated client
identities:

```sh
node Scripts/compare.js --architecture AdaptiveDDoSDefence --count 2000 --per-ip 5 --concurrency 10 --work-ms 100
node Scripts/genuine-users.js --users 30 --concurrency 10 --work-ms 10
```

Run the same pair for each architecture, one architecture at a time. Stop the
first generator after its finite workload completes, and save both reports
from `Scripts/results/`. The genuine-user report's success rate and response
times show how that architecture serves low-rate clients while the load
generator is active. Each simulated user sends a random number from one to
five requests; this models low per-IP volume, not proof that a request is
genuine.
