#!/usr/bin/env bash
# =============================================================================
# TurnUp — optional settlement keeper.
#
# WHY: Soroban contracts cannot wake up on a timer. TurnUp's settlement is
# PERMISSIONLESS (anyone may call `settle` once an event's end time has
# passed), so a dumb, stateless poller is enough to make settlement happen
# "automatically" without giving anyone custody of anything.
#
# WHAT THIS KEEPER IS:
#   - reads event_count + list_events (public views),
#   - for every event whose end time has passed and that is still
#     Open / CheckInActive, submits ONE settle transaction,
#   - never touches deposits, bonds or outcomes — those rules live in the
#     contract and the keeper has no privileged path into them,
#   - idempotent: a second settle of the same event is rejected by the
#     contract with AlreadyTerminal, so races between keepers, the
#     frontend's opportunistic button and manual calls are all harmless.
#
# SECURITY MODEL (read before deploying):
#   - The keeper key should be a dedicated throwaway account that holds
#     ONLY enough XLM for fees. It has no special rights: the contract has
#     no admin functions, no upgrade path wired to this key, and no way to
#     redirect funds — `settle` is the only thing it can do for others.
#   - Worst case if the key leaks: an attacker settles events early-before-
#     end? Impossible — the contract rejects SettleTooEarly. They can only
#     settle ended events (which is the desired outcome) and burn the
#     keeper's XLM on fees.
#   - A centralized keeper can never "steal funds, modify settlement
#     outcomes or access user signing keys": it signs nothing but its own
#     settle transactions.
#
# COST: one Soroban transaction per settled event. On Testnet that is
# effectively free; on Pubnet budget ~0.01-0.1 XLM per settlement depending
# on holder count (refund transfers dominate the resource meter). A poller
# cadence of minutes costs nothing extra — reads are free.
#
# DEPLOYMENT (any always-on box or a CI cron):
#   export TURNUP_CONTRACT_ID="C..."
#   export TURNUP_KEEPER_SECRET="S..."   # dedicated, funded, throwaway
#   export TURNUP_NETWORK="testnet"      # or "public" + mainnet RPC
#   ./settlement-keeper.sh               # foreground loop
#   # or: systemctl run it / GitHub Actions schedule / cron every 5 min:
#   #   */5 * * * * cd /srv/turnup && TURNUP_...=... ./settlement-keeper.sh --once
#
# Requires: stellar-cli (>= 22) on PATH, python3, curl.
# =============================================================================
set -uo pipefail

CONTRACT_ID="${TURNUP_CONTRACT_ID:?export TURNUP_CONTRACT_ID (the C... contract id)}"
KEEPER_SECRET="${TURNUP_KEEPER_SECRET:?export TURNUP_KEEPER_SECRET (a dedicated throwaway key)}"
NETWORK="${TURNUP_NETWORK:-testnet}"
POLL_SECONDS="${TURNUP_KEEPER_POLL_SECONDS:-120}"
WINDOW="${TURNUP_KEEPER_WINDOW:-200}"   # how many newest events to check per pass
ONCE="${1:-}"                          # "--once" for a single pass (cron mode)

readjson() {
  local fn="$1"; shift
  stellar contract invoke --id "$CONTRACT_ID" --source-account "$KEEPER_SECRET" \
    --network "$NETWORK" -- "$fn" "$@" 2>/dev/null
}

if [ -n "${TURNUP_KEEPER_ADDRESS:-}" ]; then
  KEEPER_ADDR="$TURNUP_KEEPER_ADDRESS"
else
  KEEPER_ADDR=$(python3 - "$KEEPER_SECRET" <<'PY'
import sys
try:
    from stellar_sdk import Keypair
    print(Keypair.from_secret(sys.argv[1]).public_key())
except Exception:
    print("")
PY
)
fi
if [ -z "$KEEPER_ADDR" ]; then
  echo "[keeper] cannot determine the keeper address:" >&2
  echo "[keeper]   pip install stellar-sdk  OR  export TURNUP_KEEPER_ADDRESS=G..." >&2
  exit 1
fi

echo "[keeper] contract : $CONTRACT_ID"
echo "[keeper] network  : $NETWORK"
echo "[keeper] account  : $KEEPER_ADDR"
echo "[keeper] cadence  : every ${POLL_SECONDS}s${ONCE:+ (single pass)}"

pass() {
  local now=$(date +%s)
  local count
  count=$(readjson event_count | tr -dc '0-9')
  [ -z "$count" ] && { echo "[keeper] event_count read failed; retrying next pass"; return; }
  local lo=$(( count > WINDOW ? count - WINDOW + 1 : 1 ))

  # list_events returns a JSON array of EventView structs; find every event
  # that is due for settlement: status in {1 open, 2 checkin-active} and
  # end_time <= now.
  readjson list_events --from-id "$lo" --to-id "$count" | python3 -c "
import json, sys
try:
    events = json.load(sys.stdin)
except Exception:
    sys.exit(0)
for ev in events or []:
    if ev.get('status') in (1, 2) and ev.get('end_time', 0) <= $now:
        print(ev['id'])
" | while read -r ev_id; do
      echo "[keeper] settling event #${ev_id} (ended, permissionless)"
      if stellar contract invoke --id "$CONTRACT_ID" \
           --source-account "$KEEPER_SECRET" --network "$NETWORK" \
           --send=yes -- settle --caller "$KEEPER_ADDR" --event-id "$ev_id" \
           >/dev/null 2>&1; then
        echo "[keeper]   settled #${ev_id}"
      else
        echo "[keeper]   #${ev_id} not settled (already terminal, or transient) - contract stays authoritative"
      fi
    done
}

while :; do
  pass
  [ "$ONCE" = "--once" ] && break
  sleep "$POLL_SECONDS"
done
echo "[keeper] pass complete"
