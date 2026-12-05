# MultiLevelDefense comparison architectures

This folder contains two comparison setups that use the same Node.js backend
as `MyArchitecture/adaptive-haproxy-ddos`:

- `multi-level/`: three HAProxy instances and four resource/bandwidth-limited
  backend containers, based on the multi-level design in the supplied paper.
- `round-robin/`: one HAProxy instance and four equal backend containers,
  using simple round-robin with no added bandwidth shaping.

Both setups publish the application on `127.0.0.1:8080` and expose the same
`/` and `/work?ms=N` endpoints. Run one comparison architecture at a time so
that they can all use the same test script and port. No test scripts are
included here; add the shared test script later.

## Multi-level design

The paper describes LB-1 splitting traffic into two parallel branches. LB-2
classifies its branch using Y=X/2, while LB-3 classifies its branch using
Z=1.5X. The paper's experiment has eight backends; this project adapts it to
four by assigning one container to each final rate range.

This setup uses the paper's X=100 case:

| Requests from a source IP in the rolling 10-second window | Path | Backend |
|---:|---|---|
| 1–50 | LB-1 → LB-2 | c1 |
| 51–100 | LB-1 → LB-2 | c2 |
| 101–150 | LB-1 → LB-3 | c3 |
| 151+ | LB-1 → LB-3 | c4 |

The current request is included in the count. LB-1 is authoritative and passes
its count to the selected branch using `X-A2-Client-Rate`; branch HAProxy
instances do not try to reconstruct LB-1's full count from their local tables.
For this isolated comparison lab, LB-1 uses a valid `X-Forwarded-For` value as
the simulated client IP, so the existing generators can be reused unchanged.
The public listener is bound to localhost. If the setup is later exposed beyond
the host, configure a trusted ingress proxy and accept forwarded client IPs
only from that proxy.

Backend limits match the existing A-2 experiment:

| Backend | CPU | Memory | Added egress bandwidth limit |
|---|---:|---:|---:|
| c1 | 2 CPUs | 2 GiB | None |
| c2 | 1.5 CPUs | 1.5 GiB | 20 Mbit/s |
| c3 | 1 CPU | 1 GiB | 5 Mbit/s |
| c4 | 0.5 CPU | 512 MiB | 1 Mbit/s |

Bandwidth shaping is applied by the existing Linux `tc` sidecar setup from
`Architectures/A-2-Multi-Level-Defense-System/shaping`. It limits backend
egress, so it shapes response traffic. It does not shape ingress to the
container.

## Round-robin baseline

The `round-robin` setup distributes requests sequentially across c1–c4. Each
container gets 2 CPUs and 2 GiB of memory. No additional bandwidth limit is
configured. The same backend image, endpoints, and request work setting are
used in both comparison setups.

## Run one setup at a time

From `MyArchitecture/MultiLevelDefense/multi-level`:

```sh
docker compose up -d --build
docker compose ps
docker compose logs -f lb1 lb2 lb3 c1 c2 c3 c4
```

Stop it before starting the other setup:

```sh
docker compose down
```

From `MyArchitecture/MultiLevelDefense/round-robin`:

```sh
docker compose up -d --build
docker compose ps
docker compose logs -f haproxy c1 c2 c3 c4
```

Stop it when finished:

```sh
docker compose down
```

The configurations intentionally use the same host port, 8080, to keep the
future shared test script's target URL unchanged between architectures.
