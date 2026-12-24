#!/usr/bin/env bash
# Runs the engine suites one after another and prints a summary. CI splits them over jobs; the same
# command works on a Mac (packages installed, see tests/engine/run_all.sh):
#
#   cd ~/grantfinder && bash .github/scripts/engine-suites.sh normal
#   cd ~/grantfinder && bash .github/scripts/engine-suites.sh direct
#
# normal: every tests/engine/*.test.mts there is, so a new suite can't be forgotten.
# direct: the suites run_all.sh repeats in direct job mode (how Netlify runs AI steps by default).
# A second argument "1/2" runs every other suite, "2/2" the rest.
set -uo pipefail
mode="${1:-normal}"
shard="${2:-1/1}"
if ! [[ "$shard" =~ ^([1-9])/([1-9])$ ]]; then echo "The second argument looks like 1/2 (got \"$shard\")"; exit 2; fi
index="${BASH_REMATCH[1]}"; of="${BASH_REMATCH[2]}"
if [ "$index" -gt "$of" ]; then echo "Shard $shard doesn't exist"; exit 2; fi
root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root/frontend" || exit 2

case "$mode" in
  normal) names="$(for file in ../tests/engine/*.test.mts; do basename "$file" .test.mts; done)" ;;
  direct)
    export GRANTFINDER_JOB_MODE=direct
    # The second "for suite in ..." line of run_all.sh, so there is one list to keep.
    names="$(sed -n 's/^for suite in \(.*\); do$/\1/p' ../tests/engine/run_all.sh | sed -n 2p | tr ' ' '\n')"
    ;;
  *) echo "Say normal or direct (got \"$mode\")"; exit 2 ;;
esac
if [ -z "$names" ]; then echo "No suites found for $mode"; exit 2; fi

logs="$(mktemp -d)"
failed=""; position=0
while read -r suite; do
  position=$((position + 1))
  if [ $(((position - 1) % of + 1)) -ne "$index" ]; then continue; fi
  if npx tsx "../tests/engine/$suite.test.mts" > "$logs/$suite.log" 2>&1 < /dev/null; then
    echo "ok    $suite: $(tail -1 "$logs/$suite.log")"
  else
    failed="$failed $suite"
    echo "FAIL  $suite: $(tail -1 "$logs/$suite.log")"
    if grep -q '^FAIL' "$logs/$suite.log"; then grep -A1 '^FAIL' "$logs/$suite.log" | cut -c1-600 | head -60; else tail -40 "$logs/$suite.log"; fi
  fi
done <<< "$names"
if [ -n "$failed" ]; then echo "Failed ($mode):$failed"; exit 1; fi
echo "All $mode suites passed (shard $shard)."
