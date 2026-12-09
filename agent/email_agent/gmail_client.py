"""
Gmail OAuth2 client for fetching emails by subject filter.

Auth flow (first run):
  - Reads credentials.json (OAuth2 installed-app client secret)
  - Opens a browser for consent; listens on localhost:8080 for the redirect
  - Saves token.json next to credentials.json for subsequent runs

Usage:
  emails = await fetch_emails(subject_filter="Shipment", max_results=100)
"""

import asyncio
import base64
import email as email_lib
import json
import os
import re
import threading
import time
import webbrowser
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional
from urllib.parse import urlencode, urlparse, parse_qs
from http.server import BaseHTTPRequestHandler, HTTPServer

import httpx

# ── Paths ──────────────────────────────────────────────────────────────────────
_HERE = Path(__file__).parent
_CREDS_PATH = _HERE / "credentials.json"
_TOKEN_PATH = _HERE / "token.json"

_SCOPES = "https://www.googleapis.com/auth/gmail.readonly"
_REDIRECT_URI = "http://localhost:8080"


# ── Token management ───────────────────────────────────────────────────────────

def _load_client_secrets() -> dict:
    if not _CREDS_PATH.exists():
        raise FileNotFoundError(f"credentials.json not found at {_CREDS_PATH}")
    raw = json.loads(_CREDS_PATH.read_text())
    # Support both "installed" and "web" client types
    return raw.get("installed") or raw.get("web") or {}


def _load_token() -> Optional[dict]:
    if _TOKEN_PATH.exists():
        try:
            return json.loads(_TOKEN_PATH.read_text())
        except (json.JSONDecodeError, ValueError):
            return None
    return None


def _refresh_access_token(secrets: dict, token: dict) -> dict:
    """Synchronous token refresh — runs in a thread executor, never blocks the event loop."""
    resp = httpx.post(
        secrets["token_uri"],
        data={
            "client_id": secrets["client_id"],
            "client_secret": secrets["client_secret"],
            "refresh_token": token["refresh_token"],
            "grant_type": "refresh_token",
        },
        timeout=30,
    )
    resp.raise_for_status()
    new_data = resp.json()
    token["access_token"] = new_data["access_token"]
    if "refresh_token" in new_data:
        token["refresh_token"] = new_data["refresh_token"]
    _save_token(token)
    return token


# ── OAuth2 consent flow ────────────────────────────────────────────────────────

_auth_code_holder: dict = {"code": None, "error": None}


class _OAuthCallbackHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        params = parse_qs(urlparse(self.path).query)
        if "code" in params:
            _auth_code_holder["code"] = params["code"][0]
            body = b"<html><body><h2>Authentication successful! You can close this tab.</h2></body></html>"
        else:
            _auth_code_holder["error"] = params.get("error", ["unknown"])[0]
            body = b"<html><body><h2>Authentication failed. Check the terminal.</h2></body></html>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass  # suppress default request logging


def _run_oauth_flow(secrets: dict) -> dict:
    """
    Open browser for consent, capture auth code via local server,
    exchange for token. Returns token dict.
    """
    auth_url = (
        secrets["auth_uri"]
        + "?"
        + urlencode({
            "client_id": secrets["client_id"],
            "redirect_uri": _REDIRECT_URI,
            "response_type": "code",
            "scope": _SCOPES,
            "access_type": "offline",
            "prompt": "consent",
        })
    )

    server = HTTPServer(("localhost", 8080), _OAuthCallbackHandler)
    _auth_code_holder["code"] = None
    _auth_code_holder["error"] = None

    print(f"[gmail] Opening browser for Gmail consent:\n  {auth_url}")
    webbrowser.open(auth_url)

    # Serve until we get one request (the OAuth redirect)
    server.handle_request()
    server.server_close()

    if _auth_code_holder["error"]:
        raise RuntimeError(f"OAuth consent failed: {_auth_code_holder['error']}")
    if not _auth_code_holder["code"]:
        raise RuntimeError("No auth code received from OAuth redirect")

    # Exchange code for token
    resp = httpx.post(
        secrets["token_uri"],
        data={
            "client_id": secrets["client_id"],
            "client_secret": secrets["client_secret"],
            "code": _auth_code_holder["code"],
            "redirect_uri": _REDIRECT_URI,
            "grant_type": "authorization_code",
        },
        timeout=30,
    )
    resp.raise_for_status()
    token = resp.json()
    _save_token(token)
    print(f"[gmail] Token saved to {_TOKEN_PATH}")
    return token


def _token_is_expired(token: dict) -> bool:
    """Return True if the token has no expiry info or expires within 60 seconds."""
    expires_at = token.get("expires_at")
    if expires_at:
        return time.time() >= expires_at - 60
    # No expires_at — fall back to expires_in written at save time
    return False


_TOKEN_SAVE_LOCK = threading.Lock()


def _save_token(token: dict) -> None:
    if "expires_in" in token and "expires_at" not in token:
        token["expires_at"] = time.time() + int(token["expires_in"])
    # Unique tmp file per write so concurrent refreshers can't clobber each
    # other before rename (was causing ENOENT on os.replace under bursts of
    # pubsub notifications).
    tmp = _TOKEN_PATH.with_name(f"token.tmp.{os.getpid()}.{threading.get_ident()}")
    with _TOKEN_SAVE_LOCK:
        tmp.write_text(json.dumps(token, indent=2))
        os.replace(str(tmp), str(_TOKEN_PATH))


_TOKEN_REFRESH_LOCK = threading.Lock()


def _get_valid_token() -> str:
    """Return a valid access_token, refreshing only when expired or on 400 error."""
    secrets = _load_client_secrets()
    token = _load_token()

    if token and "access_token" in token and not _token_is_expired(token):
        return token["access_token"]

    # Serialize refresh so a burst of concurrent callers does exactly ONE
    # network call; late arrivals just re-read the freshly saved token.
    with _TOKEN_REFRESH_LOCK:
        token = _load_token()
        if token and "access_token" in token and not _token_is_expired(token):
            return token["access_token"]
        if token and "refresh_token" in token:
            try:
                token = _refresh_access_token(secrets, token)
                return token["access_token"]
            except Exception as e:
                print(f"[gmail] Token refresh failed ({e}), re-running consent flow")
        elif token and "access_token" in token:
            return token["access_token"]
        # No token or refresh failed — need fresh consent
        token = _run_oauth_flow(secrets)
        return token["access_token"]


# ── Gmail API helpers ──────────────────────────────────────────────────────────

_GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1/users/me"


def _html_to_text(html: str) -> str:
    """Strip HTML tags and return readable plain text."""
    import re as _re
    text = _re.sub(r'<style[^>]*>.*?</style>', ' ', html, flags=_re.DOTALL)
    text = _re.sub(r'<script[^>]*>.*?</script>', ' ', text, flags=_re.DOTALL)
    text = _re.sub(r'<[^>]+>', ' ', text)
    text = text.replace('&nbsp;', ' ').replace('&amp;', '&').replace('&lt;', '<').replace('&gt;', '>')
    text = _re.sub(r'&#[0-9]+;', ' ', text)
    text = _re.sub(r'&[a-z]+;', ' ', text)
    text = _re.sub(r'\s+', ' ', text).strip()
    return text


def _collect_parts(payload: dict, plain_parts: list, html_parts: list) -> None:
    """Walk the MIME tree and collect all text/plain and text/html leaf parts."""
    mime = payload.get("mimeType", "")
    if mime == "text/plain":
        data = payload.get("body", {}).get("data", "")
        if data:
            plain_parts.append(base64.urlsafe_b64decode(data + "==").decode("utf-8", errors="replace"))
    elif mime == "text/html":
        data = payload.get("body", {}).get("data", "")
        if data:
            html = base64.urlsafe_b64decode(data + "==").decode("utf-8", errors="replace")
            html_parts.append(_html_to_text(html))
    for part in payload.get("parts", []):
        _collect_parts(part, plain_parts, html_parts)


def _decode_body(payload: dict) -> str:
    """Extract readable body text from a Gmail message payload.
    Prefers text/plain; falls back to text/html (tags stripped) when no plain part exists."""
    plain_parts: list = []
    html_parts: list = []
    _collect_parts(payload, plain_parts, html_parts)
    if plain_parts:
        return "\n".join(plain_parts)
    if html_parts:
        return "\n".join(html_parts)
    return ""


def _extract_header(headers: list[dict], name: str) -> str:
    for h in headers:
        if h.get("name", "").lower() == name.lower():
            return h.get("value", "")
    return ""


def _parse_message(raw: dict) -> dict:
    """Convert a raw Gmail messages.get response to a simplified dict."""
    payload = raw.get("payload", {})
    headers = payload.get("headers", [])
    subject = _extract_header(headers, "Subject")
    sender = _extract_header(headers, "From")
    date_str = _extract_header(headers, "Date")
    body = _decode_body(payload)

    # Parse date
    try:
        from email.utils import parsedate_to_datetime
        ts = parsedate_to_datetime(date_str).isoformat()
    except Exception:
        ts = datetime.now(timezone.utc).isoformat()

    import re as _re
    _current_html_cids: set[str] = set()

    def _find_first_html_cids(parts: list, found: list) -> None:
        """Walk MIME tree; extract cid: refs from the first text/html part only."""
        for part in parts:
            if found:
                return
            mime = part.get("mimeType", "")
            if mime == "message/rfc822":
                return  # don't descend into forwarded messages
            if mime == "text/html":
                data = part.get("body", {}).get("data", "")
                if data:
                    html = base64.urlsafe_b64decode(data + "==").decode("utf-8", errors="replace")
                    for cid in _re.findall(r'cid:([^"\'>\s]+)', html):
                        _current_html_cids.add(f"<{cid}>")
                    found.append(True)
                return
            if mime.startswith("multipart/"):
                _find_first_html_cids(part.get("parts", []), found)

    _find_first_html_cids(payload.get("parts", []), [])

    attachments = []
    _claimed_cids: set[str] = set()

    def _collect_attachments(parts: list, depth: int) -> None:
        for part in parts:
            mime = part.get("mimeType", "")
            if mime == "message/rfc822":
                continue
            filename = part.get("filename", "")
            att_id = part.get("body", {}).get("attachmentId")
            if filename and att_id:
                part_headers = {h["name"].lower(): h["value"] for h in part.get("headers", [])}
                disposition = part_headers.get("content-disposition", "").lower()
                content_id = part_headers.get("content-id", "").strip()

                is_real_attachment = disposition.startswith("attachment")
                is_current_inline = (
                    disposition.startswith("inline")
                    and content_id
                    and content_id in _current_html_cids
                )
                is_undispositioned_attachment = not disposition and not content_id

                if is_real_attachment or is_current_inline or is_undispositioned_attachment:
                    is_inline_embed = content_id and content_id in _current_html_cids
                    if is_inline_embed:
                        if content_id in _claimed_cids:
                            continue
                        _claimed_cids.add(content_id)
                    attachments.append({
                        "filename": filename,
                        "mimetype": mime or "application/octet-stream",
                        "attachment_id": att_id,
                        "content_id": content_id,
                        "is_inline": bool(is_inline_embed),
                    })
            elif mime.startswith("multipart/") and depth < 3:
                _collect_attachments(part.get("parts", []), depth + 1)

    _collect_attachments(payload.get("parts", []), depth=0)

    in_reply_to = _extract_header(headers, "In-Reply-To").strip()
    rfc_message_id = _extract_header(headers, "Message-ID").strip()

    return {
        "message_id": raw["id"],
        "thread_id": raw.get("threadId", raw["id"]),
        "subject": subject,
        "sender": sender,
        "timestamp": ts,
        "body": body,
        "attachments": attachments,
        "snippet": raw.get("snippet", ""),
        "in_reply_to": in_reply_to or None,
        "rfc_message_id": rfc_message_id or None,
    }


# ── Public API ─────────────────────────────────────────────────────────────────


def _get_fresh_headers() -> dict:
    """Refresh the OAuth token and return Authorization headers. Always fetches a new token."""
    token = _get_valid_token()
    return {"Authorization": f"Bearer {token}"}


_SH_REGEX = re.compile(r"SH-?\d{5,12}", re.IGNORECASE)

_DEFAULT_SH_QUERY = "SH0 OR SH1 OR SH2 OR SH3 OR SH4 OR SH5 OR SH6 OR SH7 OR SH8 OR SH9 OR SH-"


_RECYKAL_FOOTER_RE = re.compile(
    r"Thanks\s*&\s*Regards\s*Marketplace\s*Team[\s\S]*?Rapidue\s*Technologies\s*Pvt\.?\s*Ltd[^\n]*",
    re.IGNORECASE,
)

def _strip_quoted_reply(body: str) -> str:
    """Strip quoted reply chains, signatures, and Recykal footer from an email body."""
    # Strip Recykal automated footer before any other processing
    body = _RECYKAL_FOOTER_RE.sub("", body).strip()

    cut = re.search(r"\nOn [\s\S]{5,400}?wrote:", body)
    body = body[:cut.start()] if cut else body
    lines = body.splitlines()
    clean = []
    sig_markers = {"regards,", "thanks,", "thanks and regards,", "sincerely,", "--", "best regards,"}
    for line in lines:
        stripped = line.strip()
        if stripped.startswith(">"):
            break
        if stripped.lower() in sig_markers:
            break
        bare = stripped.lstrip("*").strip()
        if re.match(r"^(M|W|E|T|Ph|Tel|Phone|Fax)\s*:", bare, re.IGNORECASE):
            break
        if bare.startswith("[image:"):
            break
        clean.append(line)
    while clean and not clean[-1].strip():
        clean.pop()
    return "\n".join(clean).strip()


async def fetch_threads(
    sh_query: str = _DEFAULT_SH_QUERY,
    on_thread: callable = None,
    access_token: str = None,
    on_fetch_progress: callable = None,
    pipeline_concurrency: int = 10,
    _thread_ids: list[str] | None = None,
    known_thread_ids: set[str] | None = None,
) -> list[list[dict]]:
    """
    Fetch Gmail threads containing SH IDs (SH0-SH9 or SH- prefix full-text search).

    STREAMING PIPELINE: workers start immediately as each pagination page arrives —
    pagination and processing run concurrently instead of sequentially.

    known_thread_ids: set of thread IDs already fully stored in DB — these stubs are
    skipped before fetching full thread content, avoiding redundant API calls.

    A SH regex gate (SH-?\\d{6,12}) discards false positives after fetch.

    pipeline_concurrency: number of concurrent fetch→process workers (default 10).
    """
    loop = asyncio.get_running_loop()
    if not access_token:
        access_token = await loop.run_in_executor(None, _get_valid_token)

    _token_state = {"token": access_token}
    _token_lock = asyncio.Lock()

    async def _get_headers() -> dict:
        async with _token_lock:
            return {"Authorization": f"Bearer {_token_state['token']}"}

    async def _refresh_headers() -> dict:
        async with _token_lock:
            new_token = await loop.run_in_executor(None, _get_valid_token)
            _token_state["token"] = new_token
            return {"Authorization": f"Bearer {new_token}"}

    all_threads: list[list[dict]] = []
    fetched_count = [0]
    processed_count = [0]
    total_stubs = [0]  # updated as pages arrive; used for progress reporting
    _known = known_thread_ids or set()

    def _dedup_same_sender_ts(thread_msgs: list[dict]) -> list[dict]:
        """Remove duplicate Gmail message objects that have the same sender+timestamp.
        Gmail sometimes creates multiple message IDs for the same email (e.g. sent copy,
        delivery notification, label events). Keep the one with the longest body."""
        seen: dict[tuple, dict] = {}
        for msg in thread_msgs:
            key = (msg.get("sender", ""), msg.get("timestamp", ""))
            existing = seen.get(key)
            if existing is None:
                seen[key] = msg
            else:
                # Keep whichever has the longer body (more complete)
                if len(msg.get("body", "")) > len(existing.get("body", "")):
                    seen[key] = msg
        # Preserve original order
        kept_ids = {m["message_id"] for m in seen.values()}
        return [m for m in thread_msgs if m["message_id"] in kept_ids]

    def _dedup_inline_cids(thread_msgs: list[dict]) -> list[dict]:
        thread_claimed_cids: set[str] = set()
        for msg in thread_msgs:
            clean_atts = []
            for att in msg["attachments"]:
                cid = att.get("content_id", "")
                if cid and att.get("is_inline"):
                    if cid in thread_claimed_cids:
                        continue
                    thread_claimed_cids.add(cid)
                clean_atts.append(att)
            msg["attachments"] = clean_atts
        return thread_msgs

    # Bounded concurrency semaphore shared across all workers
    sem = asyncio.Semaphore(pipeline_concurrency)

    async def _fetch_and_process(stub: dict, worker_num: int) -> None:
        tid = stub["id"]

        # Skip threads already fully stored (batch-deduplicated by caller)
        if tid in _known:
            return

        hdrs = await _get_headers()
        async with httpx.AsyncClient(timeout=120) as c:
            resp = await c.get(
                f"{_GMAIL_BASE}/threads/{tid}",
                headers=hdrs,
                params={"format": "full"},
            )
            if resp.status_code in (401, 403):
                hdrs = await _refresh_headers()
                resp = await c.get(
                    f"{_GMAIL_BASE}/threads/{tid}",
                    headers=hdrs,
                    params={"format": "full"},
                )

        fetched_count[0] += 1
        if on_fetch_progress:
            on_fetch_progress(fetched_count[0], total_stubs[0])

        if resp.status_code != 200:
            print(f"[gmail] thread {tid} fetch failed: {resp.status_code}", flush=True)
            return

        thread_data = resp.json()
        raw_messages = thread_data.get("messages", [])
        thread_msgs = [_parse_message(m) for m in raw_messages]
        thread_msgs.sort(key=lambda m: m["timestamp"])
        thread_msgs = _dedup_inline_cids(thread_msgs)
        thread_msgs = _dedup_same_sender_ts(thread_msgs)

        # SH regex gate: discard threads where no message has an SH ID in its
        # actual subject or body (stripped of quoted reply chains).
        # Using raw body would pass threads where only a quoted historical
        # message contains an SH ID — not the current message itself.
        combined_text = " ".join(
            f"{m.get('subject', '')} {_strip_quoted_reply(m.get('body', ''))}"
            for m in thread_msgs
        )
        if not _SH_REGEX.search(combined_text):
            print(f"[gmail] thread {tid} skipped — no SH ID in subject/body (stripped)", flush=True)
            return

        all_threads.append(thread_msgs)

        if on_thread:
            processed_count[0] += 1
            try:
                await on_thread(thread_msgs, processed_count[0], total_stubs[0])
            except Exception as e:
                print(f"[gmail] on_thread failed for {tid}: {e}", flush=True)

    async def _worker(stub: dict, idx: int) -> None:
        async with sem:
            try:
                await asyncio.wait_for(_fetch_and_process(stub, idx), timeout=300)
            except asyncio.TimeoutError:
                print(f"[gmail] worker {idx} timed out after 300s for thread {stub['id']}", flush=True)

    async with httpx.AsyncClient(timeout=60) as page_client:
        if _thread_ids:
            # Explicit thread IDs — skip pagination, dispatch all workers immediately
            stubs = [{"id": tid} for tid in _thread_ids]
            total_stubs[0] = len(stubs)
            print(f"[gmail] fetch_threads: {total_stubs[0]} explicit thread IDs, concurrency={pipeline_concurrency}", flush=True)
            await asyncio.gather(*[_worker(s, i + 1) for i, s in enumerate(stubs)], return_exceptions=True)
        else:
            # STREAMING: paginate and dispatch workers concurrently
            print(f"[gmail] fetch_threads: query='{sh_query}' concurrency={pipeline_concurrency}", flush=True)
            hdrs = await _get_headers()
            page_token: Optional[str] = None
            page_num = 0
            worker_tasks: list[asyncio.Task] = []
            stub_idx = [0]

            while True:
                params: dict = {"q": sh_query, "maxResults": 500}
                if page_token:
                    params["pageToken"] = page_token
                resp = await page_client.get(f"{_GMAIL_BASE}/threads", headers=hdrs, params=params)
                if resp.status_code in (401, 403):
                    hdrs = await _refresh_headers()
                    resp = await page_client.get(f"{_GMAIL_BASE}/threads", headers=hdrs, params=params)
                resp.raise_for_status()
                data = resp.json()
                page_stubs = data.get("threads", [])
                page_token = data.get("nextPageToken")
                page_num += 1
                total_stubs[0] += len(page_stubs)
                print(f"[gmail] page {page_num}: {len(page_stubs)} stubs ({total_stubs[0]} total) — dispatching workers", flush=True)

                if on_fetch_progress:
                    on_fetch_progress(fetched_count[0], total_stubs[0])

                # Dispatch workers for this page immediately — don't wait for next page
                for stub in page_stubs:
                    stub_idx[0] += 1
                    task = asyncio.create_task(_worker(stub, stub_idx[0]))
                    worker_tasks.append(task)

                if not page_token or not page_stubs:
                    break

            if not worker_tasks:
                print("[gmail] no threads matched query", flush=True)
                return []

            print(f"[gmail] all pages fetched ({total_stubs[0]} stubs) — waiting for {len(worker_tasks)} workers", flush=True)
            await asyncio.gather(*worker_tasks, return_exceptions=True)

    return all_threads


async def fetch_thread_by_id(thread_id: str, access_token: str = None) -> list[dict] | None:
    """Fetch a single Gmail thread by ID. Returns messages sorted oldest-first, or None on error."""
    if not access_token:
        loop = asyncio.get_running_loop()
        access_token = await loop.run_in_executor(None, _get_valid_token)
    headers = {"Authorization": f"Bearer {access_token}"}
    async with httpx.AsyncClient(timeout=60) as client:
        resp = await client.get(
            f"{_GMAIL_BASE}/threads/{thread_id}",
            headers=headers,
            params={"format": "full"},
        )
        if resp.status_code != 200:
            print(f"[gmail] fetch_thread_by_id {thread_id}: HTTP {resp.status_code}", flush=True)
            return None
        thread_data = resp.json()
        raw_messages = thread_data.get("messages", [])
        thread_msgs = [_parse_message(m) for m in raw_messages]
        thread_msgs.sort(key=lambda m: m["timestamp"])
        thread_claimed_cids: set[str] = set()
        for msg in thread_msgs:
            clean_atts = []
            for att in msg["attachments"]:
                cid = att.get("content_id", "")
                if cid and att.get("is_inline"):
                    if cid in thread_claimed_cids:
                        continue
                    thread_claimed_cids.add(cid)
                clean_atts.append(att)
            msg["attachments"] = clean_atts
        return thread_msgs


async def fetch_emails(
    subject_filter: str = "Shipment",
    on_progress: callable = None,
    on_batch: callable = None,
) -> list[dict]:
    access_token = _get_valid_token()
    headers = {"Authorization": f"Bearer {access_token}"}
    all_messages: list[dict] = []
    total_fetched = 0

    async with httpx.AsyncClient(timeout=60) as client:

        async def _fetch_full(stub_id: str, sem: asyncio.Semaphore) -> Optional[dict]:
            async with sem:
                r = await client.get(
                    f"{_GMAIL_BASE}/messages/{stub_id}",
                    headers=headers,
                    params={"format": "full"},
                )
                if r.status_code != 200:
                    return None
                return _parse_message(r.json())

        page_token: Optional[str] = None
        page_num = 0

        while True:
            params: dict = {"q": f"subject:{subject_filter}", "maxResults": 50}
            if page_token:
                params["pageToken"] = page_token

            resp = await client.get(f"{_GMAIL_BASE}/messages", headers=headers, params=params)
            resp.raise_for_status()
            data = resp.json()
            page_stubs = data.get("messages", [])
            page_token = data.get("nextPageToken")
            page_num += 1

            if not page_stubs:
                break

            sem = asyncio.Semaphore(5)
            page_results = await asyncio.gather(*[_fetch_full(s["id"], sem) for s in page_stubs])
            page_msgs = [m for m in page_results if m is not None]
            all_messages.extend(page_msgs)
            total_fetched += len(page_msgs)

            if on_batch:
                on_batch(page_msgs)
            if on_progress:
                on_progress(total_fetched, total_fetched)

            print(f"[gmail] page {page_num}: fetched {len(page_msgs)} messages ({total_fetched} total)")

            if not page_token:
                break

    if not all_messages:
        return []

    from collections import defaultdict
    threads: dict[str, list[dict]] = defaultdict(list)
    for m in all_messages:
        threads[m["thread_id"]].append(m)
    for thread_msgs in threads.values():
        thread_msgs.sort(key=lambda m: m["timestamp"])
    sorted_threads = sorted(threads.values(), key=lambda msgs: msgs[0]["timestamp"])
    return [m for thread_msgs in sorted_threads for m in thread_msgs]


async def download_attachment(message_id: str, attachment_id: str) -> Optional[bytes]:
    """Download a Gmail attachment by message_id and attachment_id. Returns raw bytes or None."""
    loop = asyncio.get_running_loop()
    access_token = await loop.run_in_executor(None, _get_valid_token)
    headers = {"Authorization": f"Bearer {access_token}"}
    url = f"{_GMAIL_BASE}/messages/{message_id}/attachments/{attachment_id}"
    async with httpx.AsyncClient(timeout=60) as client:
        resp = await client.get(url, headers=headers)
        if resp.status_code != 200:
            return None
        data = resp.json().get("data", "")
        if not data:
            return None
        return base64.urlsafe_b64decode(data + "==")
