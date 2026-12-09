#!/bin/bash
# SessionEnd hook: unregister this session from the chat bus so the roster
# stays accurate without manual cleanup. (Force-killed terminals skip this;
# the server's 30-minute auto-prune covers those.)

input=$(cat)
sid=$(printf '%s' "$input" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("session_id",""))' 2>/dev/null)
namefile=/tmp/claude-bus/names/$sid
[ -s "$namefile" ] || exit 0
name=$(cat "$namefile")
. "$(dirname "$0")/bus_env.sh" 2>/dev/null || BUS_URL=${CLAUDE_BUS_URL:-https://bus.prodm.dev}

curl -s -m 3 "${BUS_AUTH[@]}" -X POST "$BUS_URL/unregister?name=$name" >/dev/null 2>&1
# Mark the session ended on the platform (card 41). A force-killed terminal skips
# this, which is exactly why liveness is derived from the heartbeat rather than
# trusting this call to arrive.
if . "$(dirname "$0")/session_api.sh" 2>/dev/null; then
  session_post "session/end" "{\"session_id\":$(json_str "$sid"),\"reason\":\"ended\"}"
fi
# Stop this session's listener so it doesn't keep polling for a dead session
pkill -f "bus_wait.sh $name" 2>/dev/null
rm -f "$namefile"
exit 0
