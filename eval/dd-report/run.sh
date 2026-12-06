#!/usr/bin/env bash
# Run the due diligence eval through nothing.
#   PROVIDER=chatgpt MODEL=gpt-6.1-sol EFFORT=high ./run.sh
# Each run gets runs/<id>/ with: work/report.md (copied back from the agent's temp dir), session/ (transcript.json,
# snapshots/, events.jsonl, meta.json), events.jsonl (stdout JSONL), metrics.json, grade.json, answer_key.json.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
PROVIDER="${PROVIDER:-chatgpt}"; MODEL="${MODEL:-gpt-6.1-sol}"; EFFORT="${EFFORT:-high}"
id="$(date -u +%Y%m%dT%H%M%SZ)-${MODEL}-${EFFORT}"
run="$here/runs/$id"
# The agent works in a fresh directory outside this repository, so neither the generator nor the answer key sits
# anywhere near it. The key is regenerated (deterministically) only at grading time.
work="$(mktemp -d "${TMPDIR:-/tmp}/lantern-XXXXXX")"
mkdir -p "$run"
python3 -I "$here/make_dataroom.py" "$work/build" > /dev/null
mv "$work/build/dataroom" "$work/dataroom"
rm -rf "$work/build"
echo "$work" > "$run/workdir.txt"
echo "run: $run"
start=$(date +%s)
set +e
node --no-warnings "$here/../../bin/nothing.js" -P "$PROVIDER" -m "$MODEL" -e "$EFFORT" \
  -C "$work" --session "$work.session" --snapshots --json ${MAX_TURNS:+--max-turns "$MAX_TURNS"} \
  -p "$(cat "$here/task.md")" > "$run/events.jsonl" 2> "$run/stderr.log"
status=$?
set -e
echo "{\"exit_status\": $status, \"wall_seconds\": $(( $(date +%s) - start ))}" > "$run/run.json"
cp -r "$work.session" "$run/session"                                         # the transcript path also stays outside the repo
mkdir -p "$run/work" && cp "$work"/*.md "$run/work/" 2>/dev/null || true      # the report (and any notes) next to the run
python3 -I "$here/make_dataroom.py" "$run/key" > /dev/null && mv "$run/key/answer_key.json" "$run/" && rm -rf "$run/key"
node --no-warnings "$here/analyze.ts" "$run"
python3 -I "$here/grade.py" "$run"
