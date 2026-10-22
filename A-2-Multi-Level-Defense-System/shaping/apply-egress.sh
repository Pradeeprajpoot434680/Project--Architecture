#!/bin/sh
set -eu

rate="${RATE_MBIT:?RATE_MBIT must be set}"
case "$rate" in
  20|5|1) ;;
  *) echo "Unsupported egress shaping rate: $rate Mbit/s" >&2; exit 2 ;;
esac

iface="${IFACE:-eth0}"
echo "Applying ${rate} Mbit/s egress limit to ${iface}"
tc qdisc replace dev "$iface" root tbf rate "${rate}mbit" burst 64kb latency 100ms
tc qdisc show dev "$iface"
exec sleep infinity
