#!/bin/sh
# Run in sequence against already isolated, separately budgeted local hosts.
set -eu
umask 077
cd "$(dirname "$0")"
if [ "$#" -eq 0 ]; then set -- a b c; fi
for edition in "$@"; do
  case "$edition" in a|b|c) ;; *) echo "Unknown edition: $edition" >&2; exit 2 ;; esac
done
if [ "${PRESENT_LIVE_ROOMOS:-}" = 1 ]; then
  label=live
else
  label="dry-$(date -u +%Y%m%dT%H%M%SZ)"
fi
unset PRESENT_PORT
for edition in "$@"; do
  if [ -f STOP ]; then echo "Stopped before $edition"; exit 0; fi
  echo "Starting $label-$edition $(date -u)"
  log="$label-$edition.log"
  if node driver.mjs "$edition" "$label" >> "$log" 2>&1; then
    echo "Finished $label-$edition $(date -u)"
  else
    tail -n 8 "$log" >&2
    exit 1
  fi
done
