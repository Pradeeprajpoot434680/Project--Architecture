#!/usr/bin/env bash

set -Eeuo pipefail

# A-2 bounded load test using Apache Benchmark.
# Sends 40 requests per source IP, with concurrency 5.

URL="${URL:-http://localhost:8080/api/health}"
REQUESTS=40
CONCURRENCY=5

# Add only source IP addresses assigned to your machine.
SOURCE_IPS=(
    "127.0.0.1"
    # "192.168.1.101"
    # "192.168.1.102"
)

# Check dependencies.
if ! command -v ab >/dev/null 2>&1; then
    echo "Error: Apache Benchmark (ab) is not installed."
    echo "Ubuntu/Debian: sudo apt install apache2-utils"
    exit 1
fi

echo "======================================"
echo " A-2 Load Test"
echo "======================================"
echo "Target:      $URL"
echo "Requests/IP: $REQUESTS"
echo "Concurrency: $CONCURRENCY"
echo

for IP in "${SOURCE_IPS[@]}"; do
    echo "--------------------------------------"
    echo "Testing source IP: $IP"
    echo "--------------------------------------"

    if [[ "$IP" != "127.0.0.1" && "$IP" != "::1" ]]; then
        if ! ip -o addr show | grep -Fq "$IP"; then
            echo "Skipping $IP: IP is not assigned to this machine."
            continue
        fi
    fi

    SAFE_IP="${IP//:/_}"
    OUTPUT="ab-${SAFE_IP}.log"

    if ab -n "$REQUESTS" \
          -c "$CONCURRENCY" \
          -B "$IP" \
          "$URL" > "$OUTPUT" 2>&1; then

        echo "Completed requests from $IP"
        echo "Results saved to: $OUTPUT"

        grep -E \
          'Complete requests:|Failed requests:|Requests per second:|Time per request:|Non-2xx responses:' \
          "$OUTPUT" || true
    else
        echo "Benchmark failed for $IP."
        cat "$OUTPUT"
    fi

    echo
    sleep 2
done

echo "======================================"
echo " Load test finished"
echo "======================================"
