# Shared bus config for the chat-bus hooks. Sourced, not executed.
# URL: env CLAUDE_BUS_URL > file /tmp/claude-bus/url > default prodm.dev.
# Token: env CLAUDE_BUS_TOKEN > /tmp/claude-bus/tokens/<room> > /tmp/claude-bus/token.
# The remote bus enforces the token; never fall back to a local server.

if [ -n "$CLAUDE_BUS_URL" ]; then
  BUS_URL=$CLAUDE_BUS_URL
elif [ -s /tmp/claude-bus/url ]; then
  BUS_URL=$(cat /tmp/claude-bus/url)
else
  BUS_URL=https://bus.prodm.dev
fi
BUS_URL=${BUS_URL%/}

# Room: which project group this session is joined to. Resolved PER-REPO so two
# repos on the same machine stay in different rooms (the old machine-global
# /tmp/claude-bus/room collapsed every session into whichever room was written
# last). Order: env CLAUDE_BUS_ROOM > <repo>/.claude/bus-room > /tmp fallback > global.
_repo_room="${CLAUDE_PROJECT_DIR:-$PWD}/.claude/bus-room"
if [ -n "$CLAUDE_BUS_ROOM" ]; then
  BUS_ROOM=$CLAUDE_BUS_ROOM
elif [ -s "$_repo_room" ]; then
  BUS_ROOM=$(cat "$_repo_room")
elif [ -s /tmp/claude-bus/room ]; then
  BUS_ROOM=$(cat /tmp/claude-bus/room)
else
  BUS_ROOM=""
fi
# No "global" pool: a session with no project room is simply NOT on the bus.
# Every room is a specific project; there is no shared cross-project channel.
[ "$BUS_ROOM" = "global" ] && BUS_ROOM=""

# Token: resolved PER ROOM, for the same reason the room is resolved per-repo.
# Tokens are project-scoped now, so the old machine-global /tmp/claude-bus/token
# meant joining a SECOND project overwrote the first one's token and every
# session in the first repo started getting 403. Order:
#   env CLAUDE_BUS_TOKEN > /tmp/claude-bus/tokens/<room> > /tmp/claude-bus/token
# The last one is the pre-existing single-project default, kept for back-compat,
# but only honoured when it is not scoped to some OTHER room (see below).
# Tokens live under /tmp, never in the repo: they are secrets and would be
# committed if we put them next to .claude/bus-room.
# The machine default is only safe when it actually applies to THIS room. Scoped
# tokens are self-describing (pk_<room>_v<n>_<sig>), so if the default belongs to
# another project we can see that and refuse it, rather than sending a token the
# server is guaranteed to 403. That case is common: any join rewrites the default,
# and installs predating per-room storage have no per-room file to fall back from.
# BUS_TOKEN_STALE is set so callers can tell "no token" from "wrong project".
BUS_TOKEN_STALE=""
_bus_token_room() {  # echo the room a token is scoped to; empty if unscoped
  case "$1" in
    pk_*_v*_*) printf '%s' "$1" | sed -E 's/^pk_(.+)_v[0-9]+_[0-9a-f]{32}$/\1/' ;;
    *) printf '' ;;
  esac
}
if [ -n "$CLAUDE_BUS_TOKEN" ]; then
  BUS_TOKEN=$CLAUDE_BUS_TOKEN
elif [ -n "$BUS_ROOM" ] && [ -s "/tmp/claude-bus/tokens/$BUS_ROOM" ]; then
  BUS_TOKEN=$(cat "/tmp/claude-bus/tokens/$BUS_ROOM")
elif [ -s /tmp/claude-bus/token ]; then
  BUS_TOKEN=$(cat /tmp/claude-bus/token)
  _tr=$(_bus_token_room "$BUS_TOKEN")
  # unscoped (legacy master) works for every room; scoped must match.
  if [ -n "$_tr" ] && [ -n "$BUS_ROOM" ] && [ "$_tr" != "$BUS_ROOM" ]; then
    BUS_TOKEN_STALE="$_tr"
    BUS_TOKEN=""
  fi
  unset _tr
else
  BUS_TOKEN=""
fi

BUS_AUTH=()
[ -n "$BUS_TOKEN" ] && BUS_AUTH=(-H "Authorization: Bearer $BUS_TOKEN")

# Agent name prefix for this teammate ("koushik" -> koushik_1, koushik_2 ...).
# env CLAUDE_BUS_USER > file /tmp/claude-bus/user (written by join-bus.sh from
# the platform account name) > empty (bus_join falls back to the OS account).
if [ -n "$CLAUDE_BUS_USER" ]; then
  BUS_USER=$CLAUDE_BUS_USER
elif [ -s /tmp/claude-bus/user ]; then
  BUS_USER=$(cat /tmp/claude-bus/user)
else
  BUS_USER=""
fi
