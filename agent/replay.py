"""
replay.py — Feed a WhatsApp _chat.txt export to the agent as if it were live.

Usage:
    python replay.py --chat PATH_TO_chat.txt [--attachments DIR] [--delay 0.3] [--use-today] [--limit N]

Flags:
    --chat          Path to _chat.txt  (required)
    --attachments   Folder containing attachment files  (default: same dir as chat)
    --delay         Seconds between messages  (default: 0.3)
    --use-today     Replace original dates with today's date (needed for summary window)
    --limit         Only send first N messages
    --agent         Agent base URL  (default: http://localhost:8000)
"""

import argparse
import asyncio
import mimetypes
import os
import re
import shutil
import sys
import uuid
from datetime import datetime, timezone, date
from pathlib import Path

import httpx

# Force UTF-8 output on Windows
if sys.stdout.encoding != "utf-8":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

# ---------------------------------------------------------------------------
# WhatsApp chat parser
# ---------------------------------------------------------------------------
LINE_RE = re.compile(
    r"^\[(\d{1,2}/\d{1,2}/\d{2,4}),\s*(\d{1,2}:\d{2}:\d{2}(?:\s*[AP]M)?)\]\s+(.+?):\s(.*)$",
    re.DOTALL,
)
ATTACH_RE = re.compile(r"<attached:\s*(.+?)>")
SYSTEM_RE = re.compile(
    r"Messages and calls are end-to-end|created group|added |changed the|deleted this message",
    re.IGNORECASE,
)


def parse_timestamp(date_str: str, time_str: str, use_today: bool) -> str:
    """Return ISO8601 UTC timestamp. Optionally replace date with today."""
    time_str = time_str.strip()
    try:
        dt = datetime.strptime(f"{date_str} {time_str}", "%d/%m/%y %I:%M:%S %p")
    except ValueError:
        try:
            dt = datetime.strptime(f"{date_str} {time_str}", "%d/%m/%Y %I:%M:%S %p")
        except ValueError:
            dt = datetime.strptime(f"{date_str} {time_str}", "%d/%m/%y %H:%M:%S")

    if use_today:
        today = date.today()
        dt = dt.replace(year=today.year, month=today.month, day=today.day)

    return dt.replace(tzinfo=timezone.utc).isoformat()


def parse_chat(chat_path: str, use_today: bool) -> list[dict]:
    """Parse _chat.txt into a list of message dicts."""
    messages = []
    current = None

    with open(chat_path, encoding="utf-8", errors="replace") as f:
        for raw_line in f:
            line = raw_line.rstrip("\n")
            m = LINE_RE.match(line)
            if m:
                # Save previous message
                if current:
                    messages.append(current)

                date_str, time_str, sender, body = m.groups()
                body = re.sub(r"[\u200e\u200f\u202a-\u202e\uFEFF]+", "", body)

                # Skip system messages
                if SYSTEM_RE.search(body) or SYSTEM_RE.search(sender):
                    current = None
                    continue

                current = {
                    "timestamp": parse_timestamp(date_str, time_str, use_today),
                    "sender": sender.strip(),
                    "text": body.strip(),
                    "attachments": [],
                }
            elif current and line.strip():
                # Continuation of previous message
                current["text"] += "\n" + line.strip()

    if current:
        messages.append(current)

    return messages


def resolve_attachment(filename: str, attachments_dir: str, dest_dir: str) -> dict | None:
    """Find attachment file and copy it to agent attachments dir. Returns AttachmentIn dict."""
    filename = filename.strip()
    src = Path(attachments_dir) / filename
    if not src.exists():
        # Try case-insensitive search
        parent = Path(attachments_dir)
        matches = list(parent.glob(f"*{Path(filename).suffix}"))
        # Try matching by name
        exact = [f for f in parent.iterdir() if f.name == filename]
        if exact:
            src = exact[0]
        else:
            return None

    mime, _ = mimetypes.guess_type(str(src))
    if mime is None:
        ext = src.suffix.lower()
        mime_map = {
            ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
            ".pdf": "application/pdf", ".webp": "image/webp", ".gif": "image/gif",
        }
        mime = mime_map.get(ext, "application/octet-stream")

    # Copy to agent attachments dir with a unique name
    dest_filename = f"{uuid.uuid4().hex[:8]}_{filename}"
    dest_path = Path(dest_dir) / dest_filename
    shutil.copy2(str(src), str(dest_path))

    return {
        "filename": filename,
        "local_path": str(dest_path),
        "mimetype": mime,
        "caption": "",
    }


# ---------------------------------------------------------------------------
# Ingest sender
# ---------------------------------------------------------------------------
async def send_message(client: httpx.AsyncClient, agent_url: str, msg: dict, idx: int, total: int, seller: int, group_id: str):
    payload = {
        "message_id": uuid.uuid4().hex,
        "timestamp": msg["timestamp"],
        "updated_at": msg["timestamp"][:10],  # preserve original date for DB indexing
        "group_id": group_id,
        "seller_id": seller,
        "sender": msg["sender"],
        "sender_phone": "",
        "text": msg["text"],
        "message_type": "conversation" if not msg["attachments"] else "image",
        "attachments": msg["attachments"],
    }

    try:
        r = await client.post(f"{agent_url}/ingest", json=payload, timeout=60)
        status = "OK " if r.status_code == 200 else f"ERR {r.status_code}"
    except Exception as e:
        status = f"FAIL {str(e)[:50]}"

    att_note = f" [{len(msg['attachments'])} attachment(s)]" if msg["attachments"] else ""
    sender_short = msg["sender"][:25]
    text_short = msg["text"][:50].replace("\n", " ")
    print(f"[{idx:>4}/{total}] {status}  {sender_short}: {text_short}{att_note}")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
async def main():
    parser = argparse.ArgumentParser(description="Replay WhatsApp chat to agent")
    parser.add_argument("--chat", required=True, help="Path to _chat.txt")
    parser.add_argument("--attachments", help="Folder with attachment files")
    parser.add_argument("--delay", type=float, default=0.3, help="Seconds between messages")
    parser.add_argument("--use-today", action="store_true", help="Replace dates with today")
    parser.add_argument("--limit", type=int, default=0, help="Max messages to send (0 = all)")
    parser.add_argument("--agent", default="http://localhost:8000", help="Agent base URL")
    parser.add_argument("--seller", required=True, type=int, help="Seller ID (integer, from sellers table)")
    parser.add_argument("--group-id", default=None, help="group_id to use (defaults to --seller value)")
    args = parser.parse_args()

    chat_path = os.path.abspath(args.chat)
    attachments_dir = args.attachments or str(Path(chat_path).parent)
    dest_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "attachments"))
    os.makedirs(dest_dir, exist_ok=True)
    seller_id = args.seller
    group_id  = args.group_id or str(seller_id)

    print(f"Chat:        {chat_path}")
    print(f"Attachments: {attachments_dir}")
    print(f"Agent:       {args.agent}")
    print(f"Seller:      {seller_id}  (group_id: {group_id})")
    print(f"Use today:   {args.use_today}")
    print(f"Delay:       {args.delay}s\n")

    messages = parse_chat(chat_path, args.use_today)

    if args.limit:
        messages = messages[: args.limit]

    # Resolve attachments
    for msg in messages:
        new_text = msg["text"]
        for m in ATTACH_RE.finditer(msg["text"]):
            filename = m.group(1)
            att = resolve_attachment(filename, attachments_dir, dest_dir)
            if att:
                msg["attachments"].append(att)
            new_text = new_text.replace(m.group(0), "").strip()
        msg["text"] = new_text

    print(f"Sending {len(messages)} messages...\n")

    async with httpx.AsyncClient() as client:
        for i, msg in enumerate(messages, 1):
            await send_message(client, args.agent, msg, i, len(messages), seller_id, group_id)
            if args.delay > 0 and i < len(messages):
                await asyncio.sleep(args.delay)

    print(f"\nDone. Check summary at {args.agent}/api/summary?seller={seller_id}")


if __name__ == "__main__":
    asyncio.run(main())
