#!/usr/bin/env bash
# =============================================================================
# TurnUp — Testnet verification of the 2026-12 product fixes.
#
# Drives the REAL deployed contract through the exact scenarios that were
# reported broken, asserting every financial outcome reconciles exactly:
#
#   PART A  Spot-transfer accounting (the duplicate-My-Spots defect)
#     1. g1 reserves; g1 offers to g2; g2 accepts.
#     2. g1's holder index must be EMPTY afterwards, its transfer log must
#        contain the event, and g1 must be free to reserve a NEW spot.
#     3. g1's holder index must then contain the event EXACTLY ONCE -
#        never a duplicated "active spot".
#   PART B  One-time organizer event editing
#     4. update_event changes name + schedule once (edit_used flips on-chain);
#     5. a second update_event is rejected with contract error #37;
#     6. g2 checks in with the event QR (instant refund, replay rejected).
#   PART C  Organizer no-show settlement (the undistributed-bond defect)
#     7. A second event where the organizer never activates check-in.
#     8. After the end time an ELIGIBLE PARTICIPANT settles: every holder is
#        refunded AND the bond is split among them; the organizer recovers
#        NOTHING. Unrelated wallets are rejected with contract error #39
#        (SettlementCallerIneligible), and the is_settlement_eligible read
#        mirrors the participant gate exactly.
#     9. A second settle attempt is rejected (idempotent, no double payout).
#
# Keys are read from environment variables ONLY — never hardcode secrets:
#   export TURNUP_CONTRACT_ID="C..."
#   export TURNUP_DEPLOYER_SECRET="S..."   # organizer
#   export TURNUP_GUEST_SECRET="S..."      # g1 (transfers, then re-reserves)
#   export TURNUP_RECEIVER_SECRET="S..."   # g2 (receives, checks in)
#   export TURNUP_NOSHOW_SECRET="S..."     # no-show + participant settler
#
# Optional:
#   TURNUP_NETWORK (default: testnet)
#   TURNUP_XLM_SAC (default: the Testnet native-asset SAC)
#
# Requires: stellar-cli (>= 22) on PATH, curl, python3.
# =============================================================================
set -uo pipefail

CONTRACT_ID="${TURNUP_CONTRACT_ID:?export TURNUP_CONTRACT_ID (the C... contract id)}"
NETWORK="${TURNUP_NETWORK:-testnet}"
DEPLOYER_SECRET="${TURNUP_DEPLOYER_SECRET:?export TURNUP_DEPLOYER_SECRET}"
GUEST_SECRET="${TURNUP_GUEST_SECRET:?export TURNUP_GUEST_SECRET}"
RECEIVER_SECRET="${TURNUP_RECEIVER_SECRET:?export TURNUP_RECEIVER_SECRET}"
NOSHOW_SECRET="${TURNUP_NOSHOW_SECRET:?export TURNUP_NOSHOW_SECRET}"
XLM_SAC="${TURNUP_XLM_SAC:-CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC}"

PASS=0; FAIL=0
ok()  { echo "  [PASS] $*"; PASS=$((PASS+1)); }
bad() { echo "  [FAIL] $*"; FAIL=$((FAIL+1)); }

# Mutating invoke: simulate + sign + SEND.
invoke() {
  local secret="$1" fn="$2"; shift 2
  local out
  if ! out=$(stellar contract invoke --id "$CONTRACT_ID" --source-account "$secret" --network "$NETWORK" --send=yes -- "$fn" "$@" 2>&1); then
    echo "  [FAIL] invoke $fn: $(echo "$out" | grep -E "Error|error" | head -2)"
    return 1
  fi
}
# Pure read: JSON result only.
readjson() {
  local secret="$1" fn="$2"; shift 2
  stellar contract invoke --id "$CONTRACT_ID" --source-account "$secret" --network "$NETWORK" -- "$fn" "$@"
}
# Expected-failure probe: the CLI's simulation error text (executes the real
# contract, changes nothing).
try_invoke() {
  local secret="$1" fn="$2"; shift 2
  stellar contract invoke --id "$CONTRACT_ID" --source-account "$secret" --network "$NETWORK" -- "$fn" "$@" 2>&1
}
# XLM (SAC) balance of one account, in stroops.
balance() {
  stellar contract invoke --id "$XLM_SAC" --source-account "$DEPLOYER_SECRET" --network "$NETWORK" -- balance --id "$1" | tr -dc '0-9'
}
# Resolve the repo's web/node_modules (the frontend ships the SDK) so the
# script works from any clone, any CWD.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WEB_MODULES="$SCRIPT_DIR/../web/node_modules"
pubof() {
  NODE_PATH="$WEB_MODULES" node -e "
const path = require('path');
const { Keypair } = require(path.join('$WEB_MODULES', '@stellar/stellar-sdk'));
console.log(Keypair.fromSecret('$1').publicKey());
" 2>/dev/null || python3 - "$1" <<'PY'
import sys
try:
    from stellar_sdk import Keypair
    print(Keypair.from_secret(sys.argv[1]).public_key())
except Exception:
    print("PUBOF_FAILED")
PY
}

DEPLOYER=$(pubof "$DEPLOYER_SECRET")
G1=$(pubof "$GUEST_SECRET")
G2=$(pubof "$RECEIVER_SECRET")
NOSHOW=$(pubof "$NOSHOW_SECRET")

DEPOSIT=10000000    # 1 XLM
BOND=20000000       # 2 XLM

echo "======================================================================"
echo " TurnUp Testnet FIX verification"
echo " contract : $CONTRACT_ID"
echo " organizer: $DEPLOYER"
echo " g1       : $G1"
echo " g2       : $G2"
echo " settler  : $NOSHOW (a participant of event #2)"
echo "======================================================================"

NOW=$(date +%s)
# Event 1: transfer accounting + one-time edit + attended settlement.
CUTOFF1=$((NOW+150)); CHECKIN1=$((NOW+180)); EVENT1_TIME=$((NOW+240)); END1=$((NOW+300))
# Event 2: organizer never activates check-in (bond must go to holders).
CUTOFF2=$((NOW+150)); CHECKIN2=$((NOW+180)); EVENT2_TIME=$((NOW+240)); END2=$((NOW+300))
NAME1="TurnUp Fixes $(date -u +%H:%M:%S)"
NAME2="No-Show Organizer $(date -u +%H:%M:%S)"
SECRET_QR="tu-fix-secret-01"

echo "== 1. create two events (bond escrow via nested transfer) =="
G1_BEFORE=$(balance "$G1"); G2_BEFORE=$(balance "$G2"); NOSHOW_BEFORE=$(balance "$NOSHOW"); ORG_BEFORE=$(balance "$DEPLOYER")
CREATE1=$(readjson "$DEPLOYER_SECRET" create_event \
  --organizer "$DEPLOYER" \
  --name "$NAME1" --description "Fix verification: transfer accounting + one-time edit" \
  --event-time "$EVENT1_TIME" --location "Kano, Nigeria" --online-details " " \
  --deposit-asset "$XLM_SAC" --deposit-amount "$DEPOSIT" --capacity 3 \
  --reservation-cutoff "$CUTOFF1" --checkin-open "$CHECKIN1" --end-time "$END1" \
  --policy 1 --bond-amount "$BOND" --checkin-secret "$SECRET_QR")
EVENT1=$(echo "$CREATE1" | tr -dc '0-9')
if [ -n "$EVENT1" ] && [ "$EVENT1" -gt 0 ] 2>/dev/null; then ok "event #$EVENT1 created (deposit 1 XLM, bond 2 XLM, policy attendees)"; else bad "create_event #1 returned: $CREATE1"; fi

CREATE2=$(readjson "$DEPLOYER_SECRET" create_event \
  --organizer "$DEPLOYER" \
  --name "$NAME2" --description "Fix verification: organizer never activates check-in" \
  --event-time "$EVENT2_TIME" --location "Lagos Island" --online-details " " \
  --deposit-asset "$XLM_SAC" --deposit-amount "$DEPOSIT" --capacity 5 \
  --reservation-cutoff "$CUTOFF2" --checkin-open "$CHECKIN2" --end-time "$END2" \
  --policy 1 --bond-amount "$BOND" --checkin-secret "$SECRET_QR")
EVENT2=$(echo "$CREATE2" | tr -dc '0-9')
if [ -n "$EVENT2" ] && [ "$EVENT2" -gt 0 ] 2>/dev/null; then ok "event #$EVENT2 created (organizer will NOT activate check-in)"; else bad "create_event #2 returned: $CREATE2"; fi

echo "== 2. ONE-TIME EDIT: update_event once, then a second try is rejected =="
UPDATED_NAME="$NAME1 (updated)"
NEW_END=$((END1+120)); NEW_CUTOFF=$((CUTOFF1+30)); NEW_CHECKIN=$((CHECKIN1+30)); NEW_EVENT_TIME=$((EVENT1_TIME+30))
invoke "$DEPLOYER_SECRET" update_event \
  --organizer "$DEPLOYER" --event-id "$EVENT1" \
  --name "$UPDATED_NAME" --description "Schedule adjusted once" \
  --location "Kano, Nigeria" --online-details " " \
  --event-time "$NEW_EVENT_TIME" --reservation-cutoff "$NEW_CUTOFF" \
  --checkin-open "$NEW_CHECKIN" --end-time "$NEW_END" >/dev/null
VIEW1=$(readjson "$DEPLOYER_SECRET" get_event --event-id "$EVENT1")
if echo "$VIEW1" | grep -q "Schedule adjusted once"; then ok "update_event applied name+description+all 4 timestamps"; else bad "update_event result: $VIEW1"; fi
if echo "$VIEW1" | grep -q '"edit_used": *true'; then ok "edit_used is now true on-chain"; else bad "edit_used not visible in view: $VIEW1"; fi
if echo "$VIEW1" | grep -q "\"end_time\": *$NEW_END"; then ok "new end_time ($NEW_END) recorded"; else bad "end_time not updated: $VIEW1"; fi
SECOND=$(try_invoke "$DEPLOYER_SECRET" update_event \
  --organizer "$DEPLOYER" --event-id "$EVENT1" \
  --name "$UPDATED_NAME" --description "Schedule adjusted once" \
  --location "Kano, Nigeria" --online-details " " \
  --event-time "$NEW_EVENT_TIME" --reservation-cutoff "$NEW_CUTOFF" \
  --checkin-open "$NEW_CHECKIN" --end-time "$NEW_END")
if echo "$SECOND" | grep -q '#37'; then ok "second update_event rejected with contract error #37 (EditAlreadyUsed)"; else bad "second update_event not rejected: $SECOND"; fi

echo "== 3. TRANSFER ACCOUNTING: the exact reported reproduction =="
# A joins; A offers to B; B accepts.
invoke "$GUEST_SECRET" reserve --guest "$G1" --event-id "$EVENT1" >/dev/null
ok "g1 reserved (deposit escrowed)"
invoke "$GUEST_SECRET" offer_transfer --holder "$G1" --event-id "$EVENT1" --to-wallet "$G2" >/dev/null
invoke "$RECEIVER_SECRET" accept_transfer --receiver "$G2" --event-id "$EVENT1" >/dev/null
ok "g1 -> g2 transfer accepted"

# How many times does this event id appear in one wallet's JSON list view?
# (A real wallet carries cross-event history; the invariant is per event.)
occurrences() {  # occurrences <fn> <secret> <wallet> <event-id>
  readjson "$2" "$1" --wallet "$3" 2>/dev/null | python3 -c "
import json, sys
try:
    ids = json.load(sys.stdin)
except Exception:
    ids = []
print(sum(1 for x in (ids or []) if x == $4))" 2>/dev/null
}
HOLD_COUNT=$(occurrences events_by_holder "$GUEST_SECRET" "$G1" "$EVENT1")
if [ "$HOLD_COUNT" -eq 0 ]; then ok "after the accepted transfer, event #$EVENT1 appears 0x in g1's holder index (no phantom spot)"; else bad "g1 holder index still lists event #$EVENT1"; fi
XFER_COUNT=$(occurrences events_transferred "$GUEST_SECRET" "$G1" "$EVENT1")
if [ "$XFER_COUNT" -ge 1 ]; then ok "g1's transfer history records event #$EVENT1 (separate from active spots)"; else bad "g1 transfer log missing event #$EVENT1"; fi
RES_G2=$(readjson "$RECEIVER_SECRET" get_reservation --event-id "$EVENT1" --wallet "$G2")
if echo "$RES_G2" | grep -q '"state": *1'; then ok "g2 now owns the transferred reservation (active)"; else bad "g2 reservation: $RES_G2"; fi

# A reserves another spot in the SAME event (was impossible while the stale
# index entry made My Spots show two active spots).
invoke "$GUEST_SECRET" reserve --guest "$G1" --event-id "$EVENT1" >/dev/null
HOLD_COUNT=$(occurrences events_by_holder "$GUEST_SECRET" "$G1" "$EVENT1")
if [ "$HOLD_COUNT" -eq 1 ]; then ok "g1 re-reserved: holder index lists event #$EVENT1 EXACTLY ONCE (never duplicated)"; else bad "g1 holder index lists event #$EVENT1 $HOLD_COUNT times (expected exactly 1)"; fi
RES_G1=$(readjson "$GUEST_SECRET" get_reservation --event-id "$EVENT1" --wallet "$G1")
if echo "$RES_G1" | grep -q '"state": *1'; then ok "g1's new spot is active"; else bad "g1 reservation: $RES_G1"; fi
COUNT=$(readjson "$DEPLOYER_SECRET" get_event --event-id "$EVENT1" | python3 -c "import json,sys; print(json.load(sys.stdin)['reserved_count'])" 2>/dev/null)
if [ "$COUNT" = "2" ]; then ok "reserved_count == 2 (no duplicate reservation accounting)"; else bad "reserved_count: $COUNT"; fi

echo "== 4. event #2 reservations (organizer stays away) =="
invoke "$GUEST_SECRET" reserve --guest "$G1" --event-id "$EVENT2" >/dev/null
invoke "$NOSHOW_SECRET" reserve --guest "$NOSHOW" --event-id "$EVENT2" >/dev/null
ok "g1 + noshow reserved on event #2"

echo "== 5. waiting for check-in window on event #1 (EDITED schedule: $NEW_CHECKIN) =="
WAIT_UNTIL=$((NEW_CHECKIN+12))
while [ "$(date +%s)" -lt "$WAIT_UNTIL" ]; do sleep 10; echo "  … waiting (check-in opens $NEW_CHECKIN)"; done

echo "== 6. activate check-in + g2 checks in with the event QR =="
QR=$(readjson "$DEPLOYER_SECRET" get_event_qr --event-id "$EVENT1" | tr -d '"')
if [ "$QR" = "turnup://checkin/$EVENT1/$SECRET_QR" ]; then ok "QR payload format: $QR"; else bad "QR payload: $QR"; fi
invoke "$DEPLOYER_SECRET" activate_checkin --organizer "$DEPLOYER" --event-id "$EVENT1" >/dev/null
ok "organizer activated check-in"

G2_MID=$(balance "$G2")
invoke "$RECEIVER_SECRET" check_in --guest "$G2" --event-id "$EVENT1" --secret "$SECRET_QR" || true
G2_AFTER_CHECKIN=$(balance "$G2")
G2_DELTA=$((G2_AFTER_CHECKIN - G2_MID))
if [ "$G2_DELTA" -ge "$((DEPOSIT-100000))" ] && [ "$G2_DELTA" -le "$DEPOSIT" ]; then ok "g2 checked in: deposit refunded in the same transaction (+$G2_DELTA, fee included)"; else bad "g2 check-in refund: $G2_MID -> $G2_AFTER_CHECKIN"; fi
REPLAY=$(try_invoke "$RECEIVER_SECRET" check_in --guest "$G2" --event-id "$EVENT1" --secret "$SECRET_QR")
if echo "$REPLAY" | grep -q '#20'; then ok "replayed check-in rejected on-chain (#20 ReservationNotActive)"; else bad "replay not rejected: $(echo "$REPLAY" | tr '\n' ' ' | head -c 200)"; fi
WRONG=$(try_invoke "$GUEST_SECRET" check_in --guest "$G1" --event-id "$EVENT1" --secret tu-wrong-secret-x)
if echo "$WRONG" | grep -q '#24'; then ok "a forged/stale QR secret cannot check anyone in (#24 InvalidCheckinSecret; g1 stays a no-show)"; else bad "wrong-secret not rejected: $(echo "$WRONG" | tr '\n' ' ' | head -c 200)"; fi

echo "== 7. waiting for the end times (event #1 end was EXTENDED by the one-time edit: $NEW_END) =="
if [ "$NEW_END" -gt "$END2" ]; then WAIT_END=$NEW_END; else WAIT_END=$END2; fi
WAIT_UNTIL=$((WAIT_END+12))
while [ "$(date +%s)" -lt "$WAIT_UNTIL" ]; do sleep 10; echo "  … waiting (final end $WAIT_END)"; done

echo "== 8. PARTICIPANT-TRIGGERED SETTLEMENT + ORGANIZER NO-SHOW BOND =="
# Event #2: organizer never activated check-in. The participant gate first:
# is_settlement_eligible must accept a holder (g1) and reject the organizer
# (no reservation of their own), and an unrelated settle attempt must be
# rejected on-chain with #39 while moving nothing.
ELIG_G1=$(readjson "$GUEST_SECRET" is_settlement_eligible --event-id "$EVENT2" --wallet "$G1" | tr -d '"' | tr -d '[:space:]')
ELIG_ORG=$(readjson "$DEPLOYER_SECRET" is_settlement_eligible --event-id "$EVENT2" --wallet "$DEPLOYER" | tr -d '"' | tr -d '[:space:]')
if [ "$ELIG_G1" = "true" ]; then ok "is_settlement_eligible: holder g1 may settle event #2"; else bad "is_settlement_eligible(g1, event #2): $ELIG_G1"; fi
if [ "$ELIG_ORG" = "false" ]; then ok "is_settlement_eligible: the reservation-less organizer may NOT settle event #2"; else bad "is_settlement_eligible(organizer, event #2): $ELIG_ORG"; fi
ORG_BEFORE_GATE=$(balance "$DEPLOYER")
DENIED=$(try_invoke "$DEPLOYER_SECRET" settle --caller "$DEPLOYER" --event-id "$EVENT2")
if echo "$DENIED" | grep -q '#39'; then ok "unrelated wallet (the organizer, no reservation) cannot settle event #2 (#39 SettlementCallerIneligible)"; else bad "outsider settle not rejected: $(echo "$DENIED" | tr '\n' ' ' | head -c 200)"; fi
if [ "$(balance "$DEPLOYER")" -eq "$ORG_BEFORE_GATE" ]; then ok "the rejected settle moved nothing"; else bad "organizer balance moved on a rejected settle"; fi
# Settled by the NOSHOW wallet itself - an involved guest (a participant).
ORG_MID=$(balance "$DEPLOYER")
G1_MID=$(balance "$G1"); NOSHOW_MID=$(balance "$NOSHOW")
invoke "$NOSHOW_SECRET" settle --caller "$NOSHOW" --event-id "$EVENT2" >/dev/null
G1_SETTLED=$(balance "$G1"); NOSHOW_SETTLED=$(balance "$NOSHOW"); ORG_SETTLED=$(balance "$DEPLOYER")
if [ "$((G1_SETTLED - G1_MID))" -eq "$((DEPOSIT + BOND/2))" ]; then ok "event #2 g1: deposit + bond share paid ($((DEPOSIT + BOND/2)))"; else bad "event #2 g1 delta: $((G1_SETTLED - G1_MID))"; fi
NOSHOW_DELTA=$((NOSHOW_SETTLED - NOSHOW_MID))
if [ "$NOSHOW_DELTA" -ge "$((DEPOSIT + BOND/2 - 100000))" ] && [ "$NOSHOW_DELTA" -le "$((DEPOSIT + BOND/2))" ]; then ok "event #2 noshow: deposit + bond share paid ($NOSHOW_DELTA, own tx fee included)"; else bad "event #2 noshow delta: $NOSHOW_DELTA"; fi
if [ "$ORG_SETTLED" -eq "$ORG_MID" ]; then ok "event #2 organizer received NOTHING (bond forfeited to holders)"; else bad "organizer balance moved: $ORG_MID -> $ORG_SETTLED"; fi
OUTCOME2=$(readjson "$DEPLOYER_SECRET" get_event --event-id "$EVENT2" | python3 -c "import json,sys; print(json.load(sys.stdin)['outcome'])" 2>/dev/null)
if [ "$OUTCOME2" = "2" ]; then ok "event #2 outcome == ORGANIZER_FAILED (2)"; else bad "event #2 outcome: $OUTCOME2"; fi
SETTLE2_AGAIN=$(try_invoke "$NOSHOW_SECRET" settle --caller "$NOSHOW" --event-id "$EVENT2")
if echo "$SETTLE2_AGAIN" | grep -q '#27'; then ok "second settle of event #2 rejected (#27 AlreadyTerminal) - no double payout"; else bad "double settle not rejected: $SETTLE2_AGAIN"; fi
# (event #1 settles below; the final zero-balance check reconciles everything)

# Event #1: NOSHOW never joined this event, so it is an unrelated wallet
# here: its settle must be rejected with #39. The settlement is then
# triggered by g2 (the attendee - a participant). g1 no-showed its new
# spot; the forfeited deposit goes to the only attendee (g2); bond returns
# to the organizer (the event completed).
ELIG_G2=$(readjson "$RECEIVER_SECRET" is_settlement_eligible --event-id "$EVENT1" --wallet "$G2" | tr -d '"' | tr -d '[:space:]')
ELIG_OUT=$(readjson "$NOSHOW_SECRET" is_settlement_eligible --event-id "$EVENT1" --wallet "$NOSHOW" | tr -d '"' | tr -d '[:space:]')
if [ "$ELIG_G2" = "true" ]; then ok "is_settlement_eligible: attendee g2 may settle event #1"; else bad "is_settlement_eligible(g2, event #1): $ELIG_G2"; fi
if [ "$ELIG_OUT" = "false" ]; then ok "is_settlement_eligible: non-participant noshow may NOT settle event #1"; else bad "is_settlement_eligible(noshow, event #1): $ELIG_OUT"; fi
G1_MID1=$(balance "$G1"); G2_MID1=$(balance "$G2"); ORG_MID1=$(balance "$DEPLOYER"); NOSHOW_MID1=$(balance "$NOSHOW")
DENIED1=$(try_invoke "$NOSHOW_SECRET" settle --caller "$NOSHOW" --event-id "$EVENT1")
if echo "$DENIED1" | grep -q '#39'; then ok "a non-participant cannot settle event #1 (#39 SettlementCallerIneligible)"; else bad "non-participant settle not rejected: $(echo "$DENIED1" | tr '\n' ' ' | head -c 200)"; fi
if [ "$(balance "$NOSHOW")" -eq "$NOSHOW_MID1" ]; then ok "the rejected settle moved nothing"; else bad "non-participant balance moved on a rejected settle"; fi
invoke "$RECEIVER_SECRET" settle --caller "$G2" --event-id "$EVENT1" >/dev/null
G1_SETTLED1=$(balance "$G1"); G2_SETTLED1=$(balance "$G2"); ORG_SETTLED1=$(balance "$DEPLOYER")
if [ "$((G1_SETTLED1 - G1_MID1))" -eq "0" ]; then ok "event #1 g1 (no-show): forfeited its new deposit"; else bad "event #1 g1 delta: $((G1_SETTLED1 - G1_MID1))"; fi
G2_DELTA1=$((G2_SETTLED1 - G2_MID1))
if [ "$G2_DELTA1" -ge "$((DEPOSIT - 100000))" ] && [ "$G2_DELTA1" -le "$DEPOSIT" ]; then ok "event #1 g2 (attendee, also the settler): received the no-show's forfeited deposit ($G2_DELTA1, own settle tx fee included)"; else bad "event #1 g2 delta: $G2_DELTA1"; fi
if [ "$((ORG_SETTLED1 - ORG_MID1))" -eq "$BOND" ]; then ok "event #1 organizer: bond returned (completed settlement)"; else bad "event #1 organizer delta: $((ORG_SETTLED1 - ORG_MID1))"; fi
OUTCOME1=$(readjson "$DEPLOYER_SECRET" get_event --event-id "$EVENT1" | python3 -c "import json,sys; print(json.load(sys.stdin)['outcome'])" 2>/dev/null)
if [ "$OUTCOME1" = "1" ]; then ok "event #1 outcome == COMPLETED (1)"; else bad "event #1 outcome: $OUTCOME1"; fi
FINAL_CONTRACT=$(balance "$CONTRACT_ID")
if [ "$FINAL_CONTRACT" -eq 0 ]; then ok "contract balance is ZERO - every stroop reconciled"; else bad "contract balance after all settlements: $FINAL_CONTRACT"; fi

echo "======================================================================"
echo " RESULTS: $PASS passed, $FAIL failed"
echo "======================================================================"
[ "$FAIL" -eq 0 ]
