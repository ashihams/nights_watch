#!/usr/bin/env bash
# Run on the VPS after compose is up.
# Usage: ./scripts/verify-vps-deploy.sh [public-base-url]
# Example: ./scripts/verify-vps-deploy.sh https://nights-watch.example.com
set -euo pipefail

PUBLIC_URL="${1:-}"

echo "==> 1. Backend health (loopback)"
curl -sfS --max-time 5 "http://127.0.0.1:3001/health" | head -c 200
echo

echo "==> 2. Dashboard (loopback)"
code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:5173/" || true)
echo "HTTP $code (expect 200)"
test "$code" = "200"

if [[ -n "$PUBLIC_URL" ]]; then
  echo "==> 3. Public control-room URL"
  pcode=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "$PUBLIC_URL/" || true)
  echo "$PUBLIC_URL → HTTP $pcode"
  [[ "$pcode" == "200" || "$pcode" == "301" || "$pcode" == "302" ]]
  hcode=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "$PUBLIC_URL/api/health" || true)
  echo "$PUBLIC_URL/api/health → HTTP $hcode (expect 200)"
  [[ "$hcode" == "200" ]]
else
  echo "==> 3. Public URL SKIP (pass base URL as arg after tunnel/Caddy is up)"
fi

echo
echo "Manual gates (not automated here):"
echo "  - Phone on mobile data: open PUBLIC_URL, Start run (inject drift) → Reject & recover → complete"
echo "DONE (automated checks passed)"
