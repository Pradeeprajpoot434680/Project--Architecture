# Multi-source workload generator for the adaptive HAProxy lab.
#
# Runs tools/traffic.js inside the lab's Docker network (ddosnet). iproute2
# is needed for `ip addr add`: the generator assigns one alias IP per client
# label so HAProxy's `track-sc0 src` stick table sees distinct source IPs.
FROM node:22-alpine

RUN apk add --no-cache iproute2

WORKDIR /tools

# Default run: 30 clients x 40 requests per round, per-client pacing
# (base 40 ms, step 0.5 ms) and one distinct source IP per client.
CMD ["node", "/tools/traffic.js", "haproxy", "8080", "30", "40", "12", "0", "40", "0.5", "source-ips"]
