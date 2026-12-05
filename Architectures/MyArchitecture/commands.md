node tools/gu.js 127.0.0.1 8080 60 10
node tools/tf1.js 127.0.0.1 8080 10 3 500 200

| Argument | Value | Meaning |
|---|---:|---|
| `node` | — | Runs the JavaScript program. |
| `tools/tf1.js` | — | Path to the heavy-load generator. |
| `127.0.0.1` | Host | HAProxy's local address. |
| `8080` | Port | HAProxy's exposed port. |
| `10` | Clients | Number of simulated clients. |
| `3` | Workers | Maximum number of concurrent in-flight requests. |
| `500` | Work duration | Requests workload using `/work?ms=500`, asking the backend to perform approximately 500 ms of synchronous CPU work. |
| `200` | Interval | Target delay of 200 ms before scheduling the next request for a client, according to the script's scheduler. |


| Argument | Value | Meaning |
|---|---:|---|
| `node` | — | Runs the JavaScript program using Node.js. |
| `tools/gu.js` | — | Path to the realistic-user generator. |
| `127.0.0.1` | Host | HAProxy's local address. |
| `8080` | Port | Port exposed by HAProxy. |
| `60` | Sessions | Total number of simulated user sessions. |
| `10` | Concurrency | Maximum number of active sessions at a time. |