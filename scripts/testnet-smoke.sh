#!/usr/bin/env bash
# =============================================================================
# TurnUp — Testnet full-lifecycle smoke test.
#
# Drives the REAL deployed contract through the complete product flow
# (the original Gno.land journey, guest-scanned event QR):
#   create (bond escrow + check-in secret) -> get_event_qr -> approve
#   -> reserve x2 -> activate check-in -> wrong-secret rejected
#   -> check-in by secret (instant refund) -> replay rejected
#   -> rotate secret (stale QR rejected) -> settle (no-show distribution)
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

echo "== 1. create_event (bond escrow + check-in secret) =="
# Approve the contract as spender for the bond first (the frontend batches
# approve + create into ONE transaction; the CLI does it in two — the
# on-chain path is identical).
invoke "$DEPLOYER_SECRET" "$XLM_SAC" approve --from "$DEPLOYER" --spender "$CONTRACT_ID" --amount 20000000 --live-until-ledger "$LIVE_UNTIL" >/dev/null
ok "organizer bond allowance approved (2 XLM)"

NOW=$(date +%s)
CUTOFF=$((NOW+120)); CHECKIN_OPEN=$((NOW+135)); EVENT_TIME=$((NOW+150)); END=$((NOW+210))
NAME="TurnUp Smoke $(date -u +%H:%M:%S)"
SECRET1="tu-smoke-secret-1"
SECRET2="tu-smoke-secret-2"
ORG_BEFORE=$(readjson "$DEPLOYER_SECRET" "$XLM_SAC" balance --id "$DEPLOYER" | tr -dc '0-9')
CREATE=$(readjson "$DEPLOYER_SECRET" "$CONTRACT_ID" create_event \
  --organizer "$DEPLOYER" \
  --name "$NAME" --description "Full lifecycle smoke run" \
  --event-time "$EVENT_TIME" --location "Kano, Nigeria" --online-details=" " \
  --deposit-asset "$XLM_SAC" --deposit-amount 10000000 --capacity 5 \
  --reservation-cutoff "$CUTOFF" --checkin-open "$CHECKIN_OPEN" --end-time "$END" \
  --policy 1 --bond-amount 20000000 --checkin-secret "$SECRET1")
EVENT_ID=$(echo "$CREATE" | tr -dc '0-9')
echo "  event id: $EVENT_ID (cutoff $CUTOFF, checkin $CHECKIN_OPEN, end $END)"
if [ -n "$EVENT_ID" ] && [ "$EVENT_ID" -gt 0 ]; then ok "created event #$EVENT_ID with 2 XLM bond"; else bad "create_event returned: $CREATE"; exit 1; fi

# The public get_event_qr view issues the predecessor's exact payload format.
QR=$(readjson "$DEPLOYER_SECRET" "$CONTRACT_ID" get_event_qr --event-id "$EVENT_ID")
QRC=$(echo "$QR" | tr -d '"')
if [ "$QRC" = "turnup://checkin/$EVENT_ID/$SECRET1" ]; then
  ok "get_event_qr issues turnup://checkin/$EVENT_ID/$SECRET1"
else
  bad "get_event_qr returned: $QR"
fi

ORG_AFTER_CREATE=$(readjson "$DEPLOYER_SECRET" "$XLM_SAC" balance --id "$DEPLOYER" | tr -dc '0-9')
if [ "$ORG_AFTER_CREATE" -lt "$ORG_BEFORE" ]; then
  ok "organizer bond escrowed ($ORG_BEFORE -> $ORG_AFTER_CREATE stroops)"
else
  bad "bond not escrowed ($ORG_BEFORE -> $ORG_AFTER_CREATE)"
fi

echo "== 2. approve + reserve x2 (one reservation per wallet) =="
GUEST_BEFORE=$(readjson "$GUEST_SECRET" "$XLM_SAC" balance --id "$GUEST" | tr -dc '0-9')
invoke "$GUEST_SECRET" "$XLM_SAC" approve --from "$GUEST" --spender "$CONTRACT_ID" --amount 10000000 --live-until-ledger "$LIVE_UNTIL" >/dev/null
invoke "$GUEST_SECRET" "$CONTRACT_ID" reserve --guest "$GUEST" --event-id "$EVENT_ID" >/dev/null
invoke "$NOSHOW_SECRET" "$XLM_SAC" approve --from "$NOSHOW" --spender "$CONTRACT_ID" --amount 10000000 --live-until-ledger "$LIVE_UNTIL" >/dev/null
invoke "$NOSHOW_SECRET" "$CONTRACT_ID" reserve --guest "$NOSHOW" --event-id "$EVENT_ID" >/dev/null
R1=$(readjson "$GUEST_SECRET" "$CONTRACT_ID" get_reservation --event-id "$EVENT_ID" --wallet "$GUEST" | python3 -c "import json,sys; print(json.load(sys.stdin)['state'])" 2>/dev/null)
R2=$(readjson "$NOSHOW_SECRET" "$CONTRACT_ID" get_reservation --event-id "$EVENT_ID" --wallet "$NOSHOW" | python3 -c "import json,sys; print(json.load(sys.stdin)['state'])" 2>/dev/null)
if [ "$R1" = "1" ] && [ "$R2" = "1" ]; then
  ok "reservations created (both guests ACTIVE)"
else
  bad "reservation states: $R1 / $R2 (expected 1 / 1)"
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

echo "== 5. check-in by scanning the event QR (instant refund) =="
# A wallet without a reservation cannot check in even with the right secret.
NO_RES=$(try_invoke "$DEPLOYER_SECRET" "$CONTRACT_ID" check_in --guest "$DEPLOYER" --event-id "$EVENT_ID" --secret "$SECRET1")
if echo "$NO_RES" | grep -qE "#19|error"; then ok "check-in without a reservation rejected"; else bad "no-reservation check-in accepted?! ($NO_RES)"; fi

# Wrong secret (a stale or forged QR payload).
BADSECRET=$(try_invoke "$GUEST_SECRET" "$CONTRACT_ID" check_in --guest "$GUEST" --event-id "$EVENT_ID" --secret tu-wrong-secret)
if echo "$BADSECRET" | grep -qE "#24|error"; then ok "wrong-secret QR rejected on-chain (#24)"; else bad "wrong secret accepted?! ($BADSECRET)"; fi

invoke "$GUEST_SECRET" "$CONTRACT_ID" check_in --guest "$GUEST" --event-id "$EVENT_ID" --secret "$SECRET1" >/dev/null
ok "guest checked in by scanning the event QR"
REPLAY=$(try_invoke "$GUEST_SECRET" "$CONTRACT_ID" check_in --guest "$GUEST" --event-id "$EVENT_ID" --secret "$SECRET1")
if echo "$REPLAY" | grep -qE "error"; then ok "check-in replay rejected on-chain"; else bad "replay accepted?!"; fi
GUEST_AFTER_CI=$(readjson "$GUEST_SECRET" "$XLM_SAC" balance --id "$GUEST" | tr -dc '0-9')
# The deposit is refunded minus the guest's own network fees (approve + reserve
# txs); anything within FEE_SLACK of the pre-reserve balance proves the refund.
FEE_SLACK=1000000
if [ "$GUEST_AFTER_CI" -ge $((GUEST_BEFORE - FEE_SLACK)) ] && [ "$GUEST_AFTER_CI" -gt "$GUEST_AFTER_RESERVE" ]; then
  ok "guest refunded INSTANTLY at check-in ($GUEST_AFTER_RESERVE -> $GUEST_AFTER_CI stroops)"
else
  bad "guest balance after check-in: $GUEST_AFTER_CI (expected ~$GUEST_BEFORE within $FEE_SLACK)"
fi

echo "== 6. rotate the check-in secret (stale QR invalidated) =="
NO_ROT=$(try_invoke "$GUEST_SECRET" "$CONTRACT_ID" rotate_checkin_secret --organizer "$GUEST" --event-id "$EVENT_ID" --new-secret "$SECRET2")
if echo "$NO_ROT" | grep -qE "#25|error"; then ok "non-organizer rotation rejected"; else bad "outsider rotated the secret?! ($NO_ROT)"; fi
invoke "$DEPLOYER_SECRET" "$CONTRACT_ID" rotate_checkin_secret --organizer "$DEPLOYER" --event-id "$EVENT_ID" --new-secret "$SECRET2" >/dev/null
QR2=$(readjson "$DEPLOYER_SECRET" "$CONTRACT_ID" get_event_qr --event-id "$EVENT_ID")
QRC2=$(echo "$QR2" | tr -d '"')
if [ "$QRC2" = "turnup://checkin/$EVENT_ID/$SECRET2" ]; then
  ok "QR payload follows the rotation (turnup://checkin/$EVENT_ID/$SECRET2)"
else
  bad "get_event_qr after rotation: $QR2"
fi
STALE=$(try_invoke "$NOSHOW_SECRET" "$CONTRACT_ID" check_in --guest "$NOSHOW" --event-id "$EVENT_ID" --secret "$SECRET1")
if echo "$STALE" | grep -qE "#24|error"; then ok "stale (pre-rotation) QR rejected on-chain (#24)"; else bad "stale secret accepted?! ($STALE)"; fi

echo "== 7. settle (permissionless, by the no-show) =="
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

echo "== 8. real tx hashes (Horizon, newest first) =="
curl -s --max-time 20 "https://horizon-testnet.stellar.org/accounts/$DEPLOYER/transactions?order=desc&limit=15" \
  | python3 -c "import json,sys; [print(' ', t['hash']) for t in json.load(sys.stdin)['_embedded']['records']]" 2>/dev/null | head -15

echo "======================================================================"
echo " RESULT: $PASS passed, $FAIL failed"
echo "======================================================================"
[ "$FAIL" -eq 0 ] || exit 1
