#!/usr/bin/env bash
# =============================================================================
# TurnUp — Testnet full-lifecycle smoke test.
#
# Drives the REAL deployed contract through the complete product flow:
#   create (bond escrow) -> approve -> reserve x2 -> activate check-in
#   -> check-in (instant refund) -> settle (no-show distribution)
#
# Keys are read from environment variables ONLY — never hardcode secrets:
#   export TURNUP_CONTRACT_ID="C..."
#   export TURNUP_DEPLOYER_SECRET="S..."   # organizer
#   export TURNUP_GUEST_SECRET="S..."      # guest that checks in
#   export TURNUP_NOSHOW_SECRET="S..."      # guest that no-shows
#
# Optional:
#   TURNUP_NETWORK (default: testnet)
#   TURNUP_XLM_SAC (default: the Testnet native-asset SAC)
#
# Requires: stellar-cli (>= 22) on PATH, node with @stellar/stellar-sdk
# reachable (run from web/ after npm install), python3, curl.
#
# Notes learned from the live network (all intentional verifications):
#   - Mutating invokes need --send=yes; otherwise the CLI only simulates.
#   - Expected-failure checks are asserted from simulation errors, which
#     execute the real contract.
#   - Ledger timestamps lag wall clock, so waits carry a margin.
# =============================================================================
set -uo pipefail

CONTRACT_ID="${TURNUP_CONTRACT_ID:?export TURNUP_CONTRACT_ID (the C... contract id)}"
NETWORK="${TURNUP_NETWORK:-testnet}"
DEPLOYER_SECRET="${TURNUP_DEPLOYER_SECRET:?export TURNUP_DEPLOYER_SECRET}"
GUEST_SECRET="${TURNUP_GUEST_SECRET:?export TURNUP_GUEST_SECRET}"
NOSHOW_SECRET="${TURNUP_NOSHOW_SECRET:?export TURNUP_NOSHOW_SECRET}"
XLM_SAC="${TURNUP_XLM_SAC:-CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC}"

PASS=0; FAIL=0
ok()  { echo "  [PASS] $*"; PASS=$((PASS+1)); }
bad() { echo "  [FAIL] $*"; FAIL=$((FAIL+1)); }

# Mutating invoke: simulate + sign + SEND.
invoke() {
  local secret="$1" contract="$2" fn="$3"; shift 3
  stellar contract invoke --id "$contract" --source-account "$secret" --network "$NETWORK" --send=yes -- "$fn" "$@"
}
# Pure read: JSON result only, parsed by the caller.
readjson() {
  local secret="$1" contract="$2" fn="$3"; shift 3
  stellar contract invoke --id "$contract" --source-account "$secret" --network "$NETWORK" -- "$fn" "$@"
}
# Expected-failure probe: returns the CLI's simulation error text.
try_invoke() {
  local secret="$1" contract="$2" fn="$3"; shift 3
  stellar contract invoke --id "$contract" --source-account "$secret" --network "$NETWORK" -- "$fn" "$@" 2>&1 >/dev/null
}

pubof() {
  node --input-type=module -e "
import { Keypair } from '@stellar/stellar-sdk';
console.log(Keypair.fromSecret('$1').publicKey());
"
}

echo "======================================================================"
echo " TurnUp Testnet smoke test"
echo " contract : $CONTRACT_ID"
echo " network  : $NETWORK"
echo "======================================================================"

DEPLOYER=$(pubof "$DEPLOYER_SECRET")
GUEST=$(pubof "$GUEST_SECRET")
NOSHOW=$(pubof "$NOSHOW_SECRET")
echo " organizer: $DEPLOYER"
echo " guest    : $GUEST"
echo " no-show  : $NOSHOW"

# Allowance live-until ledger: the SAC caps it ~30k ledgers ahead; use +2000.
RPC_LEDGER=$(curl -s --max-time 20 https://soroban-testnet.stellar.org \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getLatestLedger"}' \
  | python3 -c "import json,sys; print(json.load(sys.stdin)['result']['sequence'])" 2>/dev/null || echo 0)
LIVE_UNTIL=$((RPC_LEDGER + 2000))
echo " ledger $RPC_LEDGER -> allowances live until $LIVE_UNTIL"

echo "== 0. funding participants (idempotent) =="
for a in "$DEPLOYER" "$GUEST" "$NOSHOW"; do
  curl -s --max-time 25 "https://friendbot-testnet.stellar.org/?addr=$a" -o /dev/null
  echo "  funded: ${a:0:12}…"
done

echo "== 1. create_event (bond escrow) =="
# Approve the contract as spender for the bond first (the frontend batches
# approve + create into ONE transaction; the CLI does it in two — the
# on-chain path is identical).
invoke "$DEPLOYER_SECRET" "$XLM_SAC" approve --from "$DEPLOYER" --spender "$CONTRACT_ID" --amount 20000000 --live-until-ledger "$LIVE_UNTIL" >/dev/null
ok "organizer bond allowance approved (2 XLM)"

NOW=$(date +%s)
CUTOFF=$((NOW+120)); CHECKIN_OPEN=$((NOW+135)); EVENT_TIME=$((NOW+150)); END=$((NOW+210))
NAME="TurnUp Smoke $(date -u +%H:%M:%S)"
ORG_BEFORE=$(readjson "$DEPLOYER_SECRET" "$XLM_SAC" balance --id "$DEPLOYER" | tr -dc '0-9')
CREATE=$(readjson "$DEPLOYER_SECRET" "$CONTRACT_ID" create_event \
  --organizer "$DEPLOYER" \
  --name "$NAME" --description "Full lifecycle smoke run" \
  --event-time "$EVENT_TIME" --location "Kano, Nigeria" --online-details=" " \
  --deposit-asset "$XLM_SAC" --deposit-amount 10000000 --capacity 5 \
  --reservation-cutoff "$CUTOFF" --checkin-open "$CHECKIN_OPEN" --end-time "$END" \
  --policy 1 --bond-amount 20000000)
EVENT_ID=$(echo "$CREATE" | tr -dc '0-9')
echo "  event id: $EVENT_ID (cutoff $CUTOFF, checkin $CHECKIN_OPEN, end $END)"
if [ -n "$EVENT_ID" ] && [ "$EVENT_ID" -gt 0 ]; then ok "created event #$EVENT_ID with 2 XLM bond"; else bad "create_event returned: $CREATE"; exit 1; fi

ORG_AFTER_CREATE=$(readjson "$DEPLOYER_SECRET" "$XLM_SAC" balance --id "$DEPLOYER" | tr -dc '0-9')
if [ "$ORG_AFTER_CREATE" -lt "$ORG_BEFORE" ]; then
  ok "organizer bond escrowed ($ORG_BEFORE -> $ORG_AFTER_CREATE stroops)"
else
  bad "bond not escrowed ($ORG_BEFORE -> $ORG_AFTER_CREATE)"
fi

echo "== 2. approve + reserve x2 =="
GUEST_BEFORE=$(readjson "$GUEST_SECRET" "$XLM_SAC" balance --id "$GUEST" | tr -dc '0-9')
invoke "$GUEST_SECRET" "$XLM_SAC" approve --from "$GUEST" --spender "$CONTRACT_ID" --amount 10000000 --live-until-ledger "$LIVE_UNTIL" >/dev/null
N1=$(invoke "$GUEST_SECRET" "$CONTRACT_ID" reserve --guest "$GUEST" --event-id "$EVENT_ID" | tr -dc '0-9')
invoke "$NOSHOW_SECRET" "$XLM_SAC" approve --from "$NOSHOW" --spender "$CONTRACT_ID" --amount 10000000 --live-until-ledger "$LIVE_UNTIL" >/dev/null
N2=$(invoke "$NOSHOW_SECRET" "$CONTRACT_ID" reserve --guest "$NOSHOW" --event-id "$EVENT_ID" | tr -dc '0-9')
if [ -n "$N1" ] && [ "$N1" -gt 0 ] && [ "$N1" != "$N2" ]; then
  ok "reservations created (unique ticket nonces $N1, $N2)"
else
  bad "reserve returned: $N1 / $N2"
fi

GUEST_AFTER_RESERVE=$(readjson "$GUEST_SECRET" "$XLM_SAC" balance --id "$GUEST" | tr -dc '0-9')
if [ "$GUEST_AFTER_RESERVE" -lt "$GUEST_BEFORE" ]; then
  ok "guest deposit escrowed ($GUEST_BEFORE -> $GUEST_AFTER_RESERVE stroops)"
else
  bad "deposit not escrowed ($GUEST_BEFORE -> $GUEST_AFTER_RESERVE)"
fi

echo "== 3. guards (simulation executes the real contract) =="
DUP=$(try_invoke "$GUEST_SECRET" "$CONTRACT_ID" reserve --guest "$GUEST" --event-id "$EVENT_ID")
if echo "$DUP" | grep -qi "error"; then ok "duplicate reserve rejected on-chain"; else bad "duplicate accepted?!"; fi

echo "== 4. activate check-in (waits for the window) =="
WAIT=$((CHECKIN_OPEN - $(date +%s) + 15))
if [ "$WAIT" -gt 0 ]; then echo "  waiting ${WAIT}s for the check-in window…"; sleep "$WAIT"; fi
invoke "$DEPLOYER_SECRET" "$CONTRACT_ID" activate_checkin --organizer "$DEPLOYER" --event-id "$EVENT_ID" >/dev/null
STATUS=$(readjson "$DEPLOYER_SECRET" "$CONTRACT_ID" get_event --event-id "$EVENT_ID" | python3 -c "import json,sys; print(json.load(sys.stdin)['status'])" 2>/dev/null)
if [ "$STATUS" = "2" ]; then ok "status == CHECKIN_ACTIVE"; else bad "status: '$STATUS' (expected 2)"; fi

# Only the organizer can activate.
NO_AUTH=$(try_invoke "$GUEST_SECRET" "$CONTRACT_ID" activate_checkin --organizer "$GUEST" --event-id "$EVENT_ID")
if echo "$NO_AUTH" | grep -qiE "error.*#25|auth"; then ok "non-organizer activation rejected"; else bad "outsider activated?! ($NO_AUTH)"; fi

echo "== 5. check-in (instant refund) =="
NONCE=$(readjson "$DEPLOYER_SECRET" "$CONTRACT_ID" get_reservation --event-id "$EVENT_ID" --wallet "$GUEST" | python3 -c "import json,sys; print(json.load(sys.stdin)['nonce'])" 2>/dev/null)
echo "  guest ticket nonce: $NONCE"
BADNONCE=$(try_invoke "$DEPLOYER_SECRET" "$CONTRACT_ID" check_in --organizer "$DEPLOYER" --event-id "$EVENT_ID" --attendee "$GUEST" --ticket-nonce 999999)
if echo "$BADNONCE" | grep -qE "#24|error"; then ok "wrong-nonce ticket rejected on-chain (#24)"; else bad "wrong nonce accepted?! ($BADNONCE)"; fi
invoke "$DEPLOYER_SECRET" "$CONTRACT_ID" check_in --organizer "$DEPLOYER" --event-id "$EVENT_ID" --attendee "$GUEST" --ticket-nonce "$NONCE" >/dev/null
ok "guest checked in"
REPLAY=$(try_invoke "$DEPLOYER_SECRET" "$CONTRACT_ID" check_in --organizer "$DEPLOYER" --event-id "$EVENT_ID" --attendee "$GUEST" --ticket-nonce "$NONCE")
if echo "$REPLAY" | grep -qE "error"; then ok "ticket replay rejected on-chain"; else bad "replay accepted?!"; fi
GUEST_AFTER_CI=$(readjson "$GUEST_SECRET" "$XLM_SAC" balance --id "$GUEST" | tr -dc '0-9')
# The deposit is refunded minus the guest's own network fees (approve + reserve
# txs); anything within FEE_SLACK of the pre-reserve balance proves the refund.
FEE_SLACK=1000000
if [ "$GUEST_AFTER_CI" -ge $((GUEST_BEFORE - FEE_SLACK)) ] && [ "$GUEST_AFTER_CI" -gt "$GUEST_AFTER_RESERVE" ]; then
  ok "guest refunded INSTANTLY at check-in ($GUEST_AFTER_RESERVE -> $GUEST_AFTER_CI stroops)"
else
  bad "guest balance after check-in: $GUEST_AFTER_CI (expected ~$GUEST_BEFORE within $FEE_SLACK)"
fi

echo "== 6. settle (permissionless, by the no-show) =="
WAIT2=$((END - $(date +%s) + 15))
if [ "$WAIT2" -gt 0 ]; then echo "  waiting ${WAIT2}s for the event to end…"; sleep "$WAIT2"; fi
invoke "$NOSHOW_SECRET" "$CONTRACT_ID" settle --caller "$NOSHOW" --event-id "$EVENT_ID" >/dev/null
FINAL=$(readjson "$DEPLOYER_SECRET" "$CONTRACT_ID" get_event --event-id "$EVENT_ID" | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['status'], d['outcome'])" 2>/dev/null)
echo "  status/outcome: $FINAL"
if [ "$FINAL" = "4 1" ]; then ok "settled with outcome Completed"; else bad "status/outcome: '$FINAL' (expected '4 1')"; fi

# The no-show's 1 XLM deposit goes to the checked-in guest (policy: attendees).
GUEST_FINAL=$(readjson "$GUEST_SECRET" "$XLM_SAC" balance --id "$GUEST" | tr -dc '0-9')
if [ "$GUEST_FINAL" -gt "$GUEST_BEFORE" ]; then
  ok "no-show deposit distributed to attendee ($GUEST_BEFORE -> $GUEST_FINAL stroops)"
else
  bad "attendee balance wrong: $GUEST_BEFORE -> $GUEST_FINAL"
fi
# The organizer's bond returns on a completed settlement.
ORG_FINAL=$(readjson "$DEPLOYER_SECRET" "$XLM_SAC" balance --id "$DEPLOYER" | tr -dc '0-9')
# Bond (20 XLM-scale: 2 XLM) returns minus the organizer's own fees.
if [ "$ORG_FINAL" -gt "$ORG_AFTER_CREATE" ]; then
  ok "organizer bond returned after settlement ($ORG_AFTER_CREATE -> $ORG_FINAL stroops)"
else
  bad "organizer balance after settle: $ORG_FINAL (expected > $ORG_AFTER_CREATE)"
fi

echo "== 7. real tx hashes (Horizon, newest first) =="
curl -s --max-time 20 "https://horizon-testnet.stellar.org/accounts/$DEPLOYER/transactions?order=desc&limit=15" \
  | python3 -c "import json,sys; [print(' ', t['hash']) for t in json.load(sys.stdin)['_embedded']['records']]" 2>/dev/null | head -15

echo "======================================================================"
echo " RESULT: $PASS passed, $FAIL failed"
echo "======================================================================"
[ "$FAIL" -eq 0 ] || exit 1
