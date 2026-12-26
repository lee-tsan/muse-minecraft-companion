#!/bin/sh
# Sends a result back:  sh submit.sh result.json     (result.json holds only the JSON asked for by result_template)
# No answer, or a server error: sends the very same request again. The mailbox accepts each request_id once, so
# repeating is always safe, and waiting for the lease to run out (95 s) would be too late for the player (90 s).
# Exit codes: 0 accepted, 2 refused with a list of errors (fix result.json and run again), 3 too late or closed, 4 not reachable
set -u
DIR="${DAHYE_L2_DIR:-${TMPDIR:-/tmp}/dahye-l2}"
JOB="$DIR/job.json"
RESULT="${1:?usage: submit.sh result.json}"

field() { grep -o "\"$1\":\"[^\"]*\"" "$JOB" | head -n 1 | cut -d '"' -f 4; }
ID=$(field request_id)
LEASE=$(field lease_id)
{ printf '{"request_id":"%s","lease_id":"%s","result":' "$ID" "$LEASE"; cat "$RESULT"; printf '}'; } > "$DIR/body.json"

TRY=0
while [ "$TRY" -lt 6 ]; do
  CODE=$(curl -sS --max-time 10 -o "$DIR/reply.json" -w '%{http_code}' -X POST \
    -H "Authorization: Bearer $DAHYE_L2_TOKEN" -H 'Content-Type: application/json' \
    --data-binary "@$DIR/body.json" "$DAHYE_L2_URL/l2/jobs/$ID/result" 2>/dev/null)
  case "$CODE" in
    200) echo accepted; rm -f "$JOB" "$DIR/body.json" "$DIR/reply.json"; exit 0 ;;
    400|413|422) cat "$DIR/reply.json"; echo; exit 2 ;;
    401|404|409|410) echo "closed ($CODE)"; rm -f "$JOB"; exit 3 ;;
  esac
  TRY=$((TRY + 1))
  sleep "$TRY"
done
echo "not reachable (last code $CODE)"
exit 4
