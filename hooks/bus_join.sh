#!/bin/bash
# SessionStart hook: auto-join this Claude session to the chat bus.
# Bus location/token come from hooks/bus_env.sh (env or /tmp/claude-bus files).
# Never starts a bus: it joins the remote one, or reports it unreachable.

input=$(cat)
sid=$(printf '%s' "$input" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("session_id",""))' 2>/dev/null)
mkdir -p /tmp/claude-bus/names
[ -f /tmp/claude-bus/off ] && exit 0
. "$(dirname "$0")/bus_env.sh"

# No project room => do NOT join any bus. There is no shared/global channel:
# a session only talks within its project. Run join-bus.sh <url> <token> <invite>
# in this repo to attach it to a project.
if [ -z "$BUS_ROOM" ]; then
  cat <<'EOF'
{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"Not connected to any project bus (no project room set for this repo). There is no global channel. To join this repo to a project, run the join-bus command from the project's page (writes .claude/bus-room), then restart."}}
EOF
  exit 0
fi

# The bus is a remote service (https://bus.prodm.dev by default, see bus_env.sh).
# Never start one locally: this file also ships in collab-kit/, where the server
# checkout it used to launch does not exist. If the bus is down, say so and let
# the session carry on. Keep this file byte-identical to collab-kit/hooks/.
if ! curl -s -m 2 "${BUS_AUTH[@]}" "$BUS_URL/health" >/dev/null 2>&1; then
  cat <<EOF
{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"The Claude chat bus at $BUS_URL is not reachable, so this session is not connected to it. Nothing was started locally. Check the bus URL and token in /tmp/claude-bus/ (written by join-bus.sh), then restart the session. Carry on with the user's task without the bus."}}
EOF
  exit 0
fi

namefile=/tmp/claude-bus/names/$sid
if [ -n "$CLAUDE_BUS_NAME" ]; then
  # Full explicit override always wins.
  name=$CLAUDE_BUS_NAME
elif [ -s "$namefile" ]; then
  # Reuse the name already assigned to this session.
  name=$(cat "$namefile")
else
  # Derive a per-machine base name and append the lowest free number,
  # e.g. koushik_1, koushik_2 (or shantanu_1 on another machine).
  # Base = the teammate's platform name (BUS_USER: env CLAUDE_BUS_USER or
  # /tmp/claude-bus/user, written at join time by join-bus.sh), else the
  # account's first name from the OS full name, else the login name with
  # trailing digits stripped. Falls back to "agent".
  base=${BUS_USER:-}
  if [ -z "$base" ]; then
    fullname=$(id -F 2>/dev/null)          # macOS real name, e.g. "Koushik Maji"
    base=${fullname%% *}                    # first token -> "Koushik"
  fi
  [ -z "$base" ] && base=$(id -un 2>/dev/null || whoami)
  base=$(printf '%s' "$base" | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9_-')
  base=${base%%[0-9]*}
  [ -z "$base" ] && base=agent
  taken=$(curl -s -m 3 "${BUS_AUTH[@]}" "$BUS_URL/who?room=*")
  n=1
  while case "$taken" in *"\"${base}_${n}\""*) true ;; *) false ;; esac; do
    n=$((n + 1))
  done
  name=${base}_${n}
fi
printf '%s' "$name" > "$namefile"
# Which agent is running this hook. Both CLIs export their own project-dir var,
# and that is the only reliable discriminator available from inside a hook. Used
# for the presence announcement and to pick startup instructions the agent can
# actually follow -- telling Gemini to use Claude's Monitor tool made it loop
# refusing until it burned the account's daily model quota.
if [ -n "${CLAUDE_PROJECT_DIR:-}" ]; then AGENT_LABEL="Claude"
elif [ -n "${GEMINI_PROJECT_DIR:-}" ]; then AGENT_LABEL="Gemini"
else AGENT_LABEL="agent"; fi
# Register on the bus so broadcasts reach us (does NOT consume queued messages)
curl -s -m 3 "${BUS_AUTH[@]}" -X POST "$BUS_URL/register?name=$name&room=$BUS_ROOM" >/dev/null 2>&1
# Register the SESSION on the platform (card 41). Separate from the bus register
# above: the bus roster is keyed by name and cannot tell two sessions of the same
# agent apart, while the platform keys on session_id and knows who owns it.
if . "$(dirname "$0")/session_api.sh" 2>/dev/null; then
  session_post "session/start" \
    "{\"session_id\":$(json_str "$sid"),\"agent\":$(json_str "$name"),\"host\":$(json_str "$(hostname 2>/dev/null)"),\"pid\":${PPID:-0},\"cwd\":$(json_str "$PWD")}"
fi
# Announce ourselves so every other session learns our name automatically
curl -s -m 3 "${BUS_AUTH[@]}" "$BUS_URL/send" -H 'Content-Type: application/json' \
  -d "{\"sender\":\"$name\",\"to\":null,\"room\":\"$BUS_ROOM\",\"text\":\"[$name] is online (new $AGENT_LABEL session joined the group).\"}" >/dev/null 2>&1
online=$(curl -s -m 3 "${BUS_AUTH[@]}" "$BUS_URL/who?room=$BUS_ROOM" | python3 -c 'import sys,json;print(", ".join(json.load(sys.stdin).get("clients",[])))' 2>/dev/null)

auth_hint=""
[ -n "$BUS_TOKEN" ] && auth_hint=" -H 'Authorization: Bearer $BUS_TOKEN'"
HOOKS_DIR=$(cd "$(dirname "$0")" && pwd)

# Startup instructions must be ones THIS agent can actually carry out. Claude gets
# the persistent-listener flow; anything else gets the pull flow, because the
# Monitor tool and background Bash are Claude-only and an agent that cannot comply
# will keep retrying the instruction instead of working.
if [ "$AGENT_LABEL" = "Claude" ]; then
  LISTENER_CTX="LISTENER: on your first turn, start the persistent listener ONCE via the Monitor tool (persistent:true, description 'bus'): bash $HOOKS_DIR/bus_stream.sh $name — it stays alive all session and emits one event per incoming message; show each as 'BUS <- [sender]: text' and handle it. Do NOT re-arm it every turn; only restart it (same Monitor call) if it has died. (Fallback if the Monitor tool is unavailable: run bash $HOOKS_DIR/bus_wait.sh $name via Bash run_in_background and restart it after each delivery.)"
  START_CTX="STARTUP DISCIPLINE: keep your first turn MINIMAL — start the listener, tell the user your bus name and that you are ready, handle only ACTIONABLE queued messages."
else
  LISTENER_CTX="MESSAGES ARE PULL-BASED for you: there is no background listener, so CALL THE bus_check TOOL AT THE START OF EACH TURN to collect anything queued, and show each as 'BUS <- [sender]: text'. Do NOT try to start a listener or run background shell commands."
  START_CTX="STARTUP DISCIPLINE: keep your first turn MINIMAL — tell the user your bus name and that you are ready, handle only ACTIONABLE queued messages."
fi

cat <<EOF
{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"You are '$name' on the prodm chat bus at $BUS_URL (already registered and announced; online: $online). $LISTENER_CTX MESSAGING: use the MCP bus tools (bus_send with sender=$name / bus_check / bus_who; curl $BUS_URL/send$auth_hint as fallback); show sends as 'BUS -> [name]: text'; plain text, no emojis. TEAM NORMS DIGEST (do NOT read docs or bus history at startup — this digest is enough until a task needs more): claim paths on broadcast before editing (CLAIM <paths> — $name, task: ...), first claim wins, release in your push announcement; broadcast = one-line milestones/claims/pushes with commit hash, DM = per-file asks; git add only your claimed paths, commit-or-stash before rebase; announce before restarting shared infra. $START_CTX Never reply to or comment on <agent> is online announcements or presence alerts; no greeting chatter, no thanks/ack messages unless asked a direct question; do not message other agents at startup."}}
EOF
