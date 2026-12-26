#!/bin/sh
# Muse hook: asks Dahye's mailbox for work. Prints nothing (stay silent, 0 tokens) unless there is a job.
# Needs DAHYE_L2_URL (https://...) and DAHYE_L2_TOKEN in the environment. Never write them into this file.
# With a job: saves it to $DAHYE_L2_DIR/job.json and prints its path. Exit code 0 in both cases.
set -u
DIR="${DAHYE_L2_DIR:-${TMPDIR:-/tmp}/dahye-l2}"
mkdir -p "$DIR"

# The same claim_id is used again until an answer arrives. If the answer to a claim got lost on the way,
# the mailbox hands out the same job again instead of keeping it locked until the lease runs out.
[ -s "$DIR/claim_id" ] || echo "c_$(date +%s)_$$" > "$DIR/claim_id"
CLAIM=$(cat "$DIR/claim_id")

CODE=$(curl -sS --max-time 10 -o "$DIR/answer.json" -w '%{http_code}' \
  -H "Authorization: Bearer $DAHYE_L2_TOKEN" "$DAHYE_L2_URL/l2/jobs/pending?claim_id=$CLAIM" 2>/dev/null)

case "$CODE" in
  200) mv "$DIR/answer.json" "$DIR/job.json"; rm -f "$DIR/claim_id"; echo "$DIR/job.json" ;;
  204) rm -f "$DIR/claim_id" "$DIR/answer.json" ;;
  *) rm -f "$DIR/answer.json" ;; # no clear answer: keep the claim_id and ask again next time
esac
exit 0
