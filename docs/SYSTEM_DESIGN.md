# Reflow System Design

> Conversation-intelligence platform for Acme Corp. It ingests WhatsApp groups and Gmail threads, OCRs attached documents, classifies every message against a per-vertical taxonomy, groups documents into transaction clusters, suggests the marketplace shipment each cluster belongs to, and maintains rolling summaries and pending actions for a human dashboard.
>
> **Status of this doc:** This document describes branch `sanket_dev`, read on 2026-12-02. The baseline it was derived from was written for branch `atharva`. Everything is **as built**, read from the working tree, except sections marked *(proposal)* (§14 targets, §17 roadmap, and the proposals inside §7.8), which are recommendations. Items that could not be confirmed from the repo are marked **verify**, with the check to run. `ARCHITECTURE.md` no longer exists on this branch; where `docs/README.md`, `docs/system-overview.md` or code comments disagree with the code, see §16.1.
>
> **Deep dives:** backend runtime and persistence in §5 · agent and LLM orchestration in §6 · knowledge graph in §7 · data model in §8 · processing records and logs in §13.

---

## 1. Problem, Goals, Non-Goals

**Problem.** Acme Corp's marketplace operations run on WhatsApp groups (seller, ops, buyer, transporter) and shipment emails. Deal state, documents (e-way bills, weighbridge slips, invoices), disputes and next steps are buried in unstructured chat. Ops cannot answer "what is pending on shipment SH123456?" without scrolling, and cannot tell which marketplace shipment a photographed weighbridge slip belongs to.

**Goals**
1. Capture every message, email and attachment from monitored sources, losslessly.
2. Turn it into structure: category, sub-category, extracted document fields, shipment IDs.
3. Maintain a *living* summary and an auditable list of open actions per conversation **and per shipment** (cross-conversation).
4. Group the documents of one load into a transaction cluster and suggest the matching marketplace shipment (and, for seller groups, sales order) for people to confirm.
5. Serve multiple teams and verticals from one deployment with isolated data, taxonomies and prompts.
6. Be re-runnable: historical dumps and re-classification must not corrupt live state.

**Non-goals (today):** sending messages back to chats (code exists, dormant), acting as system of record for transactions (they are derived data; people confirm shipments in the marketplace's own tool), real-time (<1 s) UX.

---

## 2. Context

```mermaid
flowchart LR
  subgraph Sources
    WA[WhatsApp groups]
    GM[Gmail mailboxes]
    DUMP[Exported _chat.txt]
    MPP[Marketplace portal]
  end
  subgraph Reflow
    BOT[Node bot<br/>Baileys]
    AGENT[Python agent<br/>FastAPI]
    UI[Next.js dashboard]
    DB[(MySQL<br/>ai_communication)]
    S3[(S3 bucket)]
  end
  subgraph Marketplace_side[Marketplace side]
    MPDB[(Marketplace MySQL<br/>mp_shipment_ocr_documents,<br/>mp_shipment, sales orders)]
    MPS3[(Marketplace S3 bucket<br/>copy of documents)]
    STK[(Stakeholders MySQL<br/>vendor_details,<br/>customer_details)]
  end
  subgraph External
    GROQ[Groq<br/>gpt-oss-120b]
    GEM[Gemini 2.5 Flash<br/>OCR, graphs<br/>Vertex or API key]
    PUBSUB[GCP Pub/Sub]
    AUDIT[Compliance audit API]
    SLACK[Slack webhook]
  end
  WA --> BOT --> AGENT
  GM --> PUBSUB --> AGENT
  DUMP --> UI --> AGENT
  MPP -->|POST /api/marketplace/shipment| UI
  UI -->|passthrough| AGENT
  AGENT --> DB
  AGENT --> S3
  AGENT -->|copy of marketplace documents| MPS3
  AGENT -->|document rows, suggestions| MPDB
  AGENT -->|read shipments, sales orders| MPDB
  STK -.->|parties sync, manual CLI| AGENT
  AGENT --> GROQ
  AGENT --> GEM
  AGENT --> AUDIT
  AGENT --> SLACK
  UI --> DB
  UI --> AGENT
  UI --> BOT
```

The stakeholders database is read only by the `migrate_channels_parties.py` CLI (and by the sales-order matcher through the marketplace connection for drop addresses and buyer names). The CLI copies businesses into the `parties` table. Everything else reads `parties`, not the stakeholders database.

**Actors:** *Admin* (legacy singleton bot, all data), *Tenant user* (own WhatsApp session, Gmail, entity types, prompts), *Ops reader* (dashboard only), *Marketplace portal* (system that pushes shipments), *Marketplace reviewer* (confirms shipments and document types in the marketplace's own tooling, outside Reflow).

---

## 3. Component Architecture

| Component | Tech | Port | Responsibility | State |
|---|---|---|---|---|
| **Bot** | Node >=20 (Docker image: Node 22), Baileys, `node:http` | 3001 | WhatsApp sockets (admin singleton plus one per tenant), media download, forward to agent, control API | `auth_store/` (sessions), `message_cache/`, `media_store/`, `sellers/`, `config/default_<APP_ENV>.yaml` on local disk |
| **Agent** | Python 3.12, FastAPI, aiomysql, `langchain-groq`, `google-genai` | 8000 | Ingest, OCR then classify then summarize pipeline, document linking, marketplace sync, shipment suggestion, replay and batch jobs, Gmail ingest, all domain APIs | Stateless apart from in-process `asyncio` tasks and module-level dicts |
| **UI** | Next.js 16 (App Router), React 18, mysql2 | 3000 | Auth, entity and channel browsing, 3-panel views, prompt editor, bot control, business linking | Cookie `wa_auth`; reads MySQL directly **and** proxies to agent |
| **MySQL** | 8.x (8.4 per the DevOps doc) | 3306 | Database `ai_communication`, single shared schema, all tenants. The agent also reads and writes the separate marketplace database and reads the stakeholders database | Source of truth |
| **S3** | AWS | n/a | Attachments under `S3_PREFIX`, presigned reads (default 1 h). A second, marketplace-owned bucket receives a copy of documents that go to the marketplace | Blob store |

### 3.1 Bot internals
Event bus (`TypedEventBus`) wiring: Ingestion, Trigger, Workflow, Storage, AI, Dispatch, Action Items. **Only ingestion is live.** The Trigger, Workflow, AI-router, Dispatch and Action-Item layers are implemented but dormant (`initStorage()` returns nulls). The stage config `config/default_stage.yaml` defines `capture` workflows. The prod config `config/default_prod.yaml` is 35 lines with no groups; groups are added from the UI Connect page. Live behaviour reduces to: *Baileys event, parse, cache JSON for the UI, download media, `POST /ingest`*. The storage listener that wrote a second UUID-named media copy and `media_index.json` was removed.

Two ingestion paths exist side by side:
- **Admin singleton** (`baileysClient`): chats filtered by `monitoredChatIds`, resolved agent-side by the chat id. On start it asks for the live WhatsApp Web version (`fetchLatestWaWebVersion`) and falls back to the Baileys default.
- **Per-tenant** (`MultiTenantManager`, `auth_store/user-<uuid>/`): every group the user's phone sees is forwarded with `owner_user_id`; the agent **auto-creates** a `channels` row on first message. The tenant bot still uses only `fetchLatestBaileysVersion()`.

The runnable entry point is `src/index.js`. `src/index.ts` lacks `MultiTenantManager` and the `/mt/*` routes, `dist/` does not exist, and the committed compiled `.js` files sit next to the `.ts` files. Environment files load through `src/env.js` (`.env_<APP_ENV>`).

### 3.2 Agent internals

```
main.py (≈3.1k lines: router, pipeline orchestration, jobs, graph gen, S3, audit, Slack, media cleanup)
├─ config.py                 config_<APP_ENV>.yaml loader (stage | prod)
├─ models.py                 request/response models
├─ whatsapp_agent/           classifier.py · prompts*.yml · prompt_map.yml (entity_type → prompt file)
├─ email_agent/              gmail_client.py · email_ingest.py · classifier.py (own taxonomy)
│                            · server.py (legacy standalone server, not started by any script)
├─ document_extractor.py     Gemini OCR → typed JSON; shared Gemini client (get_client)
├─ summarizer.py             delta summary + action diff (Groq)
├─ prompt_resolver.py        group > entity > user-default > built-in template
├─ mysql_storage.py          all SQL for the main database (≈1.7k lines)
├─ link_document.py          NEW  document → transaction cluster linker (rules, no LLM)
├─ marketplace_doc_sync.py   NEW  writes documents into the marketplace DB table
├─ marketplace_shipments.py  NEW  receives shipments pushed by the marketplace
├─ shipment_matcher.py       NEW  scores clusters against shipments (no LLM)
├─ sales_order_matcher.py    NEW  scores clusters against open sales orders (no LLM)
├─ migrate_channels_parties.py  NEW  CLI: sync parties from stakeholders, link channels
├─ backfill_summary_links.py CLI: writes summary_action_links (Gemini)
├─ replay.py                 CLI seeder (not used by UI)
└─ migrations/               000_schema.sql · 000_seed.sql · 004 … 011
```

The `storage.py` re-export shim no longer exists. `main.py` and `email_ingest.py` import from `mysql_storage` directly.

### 3.3 UI internals
Two parallel route trees `email/*` and `whatsapp/*` (each with its own `api/` and `components/`), one shared entity landing page (`/email/entities`). Root-level `ui/app/api/*` and the root pages `seller`, `simulate`, `connect`, `live`, `entities` are legacy. `ui/proxy.ts` is the auth middleware. Route handler counts: 45 under `ui/app/api`, 32 under `ui/app/whatsapp/api`, 34 under `ui/app/email/api` (111 in total). `TransactionsPanel.tsx` is now one shared component. The travel panels were deleted. `LinkedBusiness.tsx` and `PartyPicker.tsx` are the business-linking card and picker on the channel page and the Connect page. UI config comes from `config_<APP_ENV>.yaml` (`ui/lib/db.ts`) and `.env_<APP_ENV>` (`ui/next.config.mjs`). `next.config.mjs` sets `typescript.ignoreBuildErrors: true` (13 known type errors). The UI database session time zone is `+05:30`.

### 3.4 Frameworks and inter-component communication

**No agent framework is used.** A search of `agent/` and `src/` finds no LangGraph, CrewAI, AutoGen, `AgentExecutor`, ReAct loop or tool-calling. The "agent" is a FastAPI service running a fixed pipeline of single-shot LLM calls (§6.1). None of the new document modules (§6.8) call an LLM.

`agent/requirements.txt` now pins every dependency (18 direct). The root `requirements.txt` is a single line, `-r agent/requirements.txt`.

| Layer | Libraries (pinned in `agent/requirements.txt`) |
|---|---|
| Agent service | FastAPI 0.115.0, uvicorn[standard] 0.46.0, pydantic 2.13.3, one asyncio event loop, Python 3.12 |
| LLM clients | `langchain-groq` 0.2.1 (`ChatGroq`) with `langchain-core` 0.3.84 for classify and summarize; `google-genai` 1.10.0 called directly for OCR, graphs and the link backfill; `google-auth` 2.29.0 for Vertex credentials |
| Output repair, documents | `json-repair` 0.28.4; PyMuPDF 1.27.2.3 (first PDF page only); `openpyxl` 3.1.5 and `xlrd` 2.0.1 for spreadsheets |
| Data and storage | `aiomysql` 0.2.0 with raw SQL (no ORM); `boto3` 1.42.87 for S3; `httpx` 0.28.1; `bcrypt` 5.0.0 |
| Bot | Node >=20, `@whiskeysockets/baileys` ^6.7.16 (lockfile resolves 6.7.21), `node:http`, zod, pino, `@anthropic-ai/sdk` and `openai` (dormant AI-router layer) |
| UI | Next ^16.1.6 (lockfile 16.2.4), React ^18.3.1, `mysql2` ^3.20.0, Tailwind ^3.4.4 |

There is **no `ChatGoogleGenerativeAI` path any more**. `langchain_google_genai`, `aiosqlite` and `Pillow` were removed from the requirements, and no agent source file imports them. LangChain is used only as a thin client for Groq: no chains, agents, memory or tools.

**Gemini client selection (Vertex or API key).** `document_extractor.get_client()` builds one process-wide client. If `VERTEX_CREDENTIALS` (a path, set in `config_<APP_ENV>.yaml`) is set, it loads the service-account file and creates a Vertex client with project `VERTEX_PROJECT` (falling back to the credential's project) and location `VERTEX_LOCATION` (default `global`). Otherwise it uses `GEMINI_API_KEY`. The old rule "Vertex if `agent/service-account.json` exists" no longer applies, and no code references that file. OCR, the entity graph and the link backfill share this client.

**verify** Production package versions. The checked-in local `agent/venv` holds newer builds than the pins (for example `google-genai` 1.75.0, `langchain-core` 1.5.3, `google-auth` 2.56.2). Run `pip freeze` in the deployed environment, and test the `Client(..., credentials=...)` and `ThinkingConfig` calls against `google-genai==1.10.0`. The "no timeout or retry" statement for Groq in §5.5 also depends on the installed `langchain-groq` (the venv build defaults to `max_retries=2`).

**How the parts talk.** Everything is plain HTTP with JSON bodies plus shared MySQL databases and a shared disk. There is no message queue, event stream or RPC.

| From to | Mechanism | Notes |
|---|---|---|
| Bot to Agent | `POST /ingest`, one per message | Synchronous; returns after OCR, classify, document linking and the delta summary. Media passed as `local_path` on a shared disk, not as bytes. No retry (§15, item 4). The admin path deletes the downloaded file when the call fails. |
| Gmail to Agent | Pub/Sub push to `/api/gmail/pubsub`, then Gmail REST via `httpx` | Handler queues the fetch with FastAPI `BackgroundTasks` (§4.2, §5.7). |
| **Marketplace to Agent** | `POST /api/marketplace/shipment`, JSON body | **New inbound path.** Reaches the agent directly or through the UI passthrough route `/api/marketplace/shipment`. No authentication on either (§11). Upserts `marketplace_shipments` and schedules a background re-score. |
| UI to Agent | Next.js route handlers proxy to `AGENT_URL` (default `http://localhost:8000`) | About half the routes (replay, run, documents, summary, graphs, transactions). |
| UI to MySQL | Direct `mysql2` queries | The other half (actions, channels, members, entity types, parties). |
| UI to Bot | HTTP to a hardcoded `http://localhost:3001` (13 files; `BOT_URL` is a code constant, not an environment variable) and `child_process` spawn/kill | Requires UI and bot on one host (§12). |
| Agent to UI | SSE on `/api/email-events` | Email progress and `source_changed`. |
| Agent to marketplace MySQL | Own aiomysql pool (min 1, max 3) | Document rows, suggestion writes, shipment and sales-order reads. Disabled when `MARKETPLACE_DB_HOST` is empty. |
| Agent to marketplace S3 | boto3 upload in a 4-thread pool | Copy of documents that go to the marketplace. |
| Agent to external | Groq, Gemini (Vertex or API key), S3; fire-and-forget `asyncio.create_task` to the audit API and Slack | Unreferenced tasks (§5.3). |
| Inside the agent | Direct function calls; state passes through MySQL, not the LLM | `main.py` and `email_ingest.py` are joined by injected function references (§5.2). |

---

## 4. Core Flows

### 4.1 Live WhatsApp message

```mermaid
sequenceDiagram
  participant WA as WhatsApp
  participant Bot
  participant Agent
  participant G as Gemini
  participant Q as Groq
  participant DB as MySQL
  participant S3
  participant MP as Marketplace DB and bucket
  WA->>Bot: messages.upsert
  Bot->>Bot: parse, write message_cache JSON, download media to media_store
  Bot->>Agent: POST /ingest {message, attachments[{filename,mimetype,local_path}], owner_user_id?}
  Agent->>DB: resolve channel (chat id [+owner]) / auto-create
  loop each attachment
    Agent->>G: OCR (magic-byte mimetype)
    Agent->>S3: upload, up to 3 attempts (+ marketplace bucket copy)
    Agent->>Agent: delete local file
  end
  Agent->>Q: classify (prompt by entity_type, sees OCR fields)
  Agent->>DB: upsert wa_events, wa_event_documents
  Agent->>DB: link_document (cluster into transactions)
  Agent-->>MP: create_task(document sync, then shipment suggestion)
  Agent-->>Agent: create_task(audit push)
  Agent->>Q: delta summary: this message + last 3 earlier messages
  Agent->>DB: summaries, pending_actions, action_history
  Agent-->>Agent: create_task(Slack notify on key bullets)
  Agent-->>Bot: {status, category, summary_updated}
```

Properties:
- **Synchronous per message.** The HTTP call returns after OCR, classification, `link_document` and the delta summary. The marketplace sync, the shipment-suggestion refresh, the audit push and the Slack post are fire-and-forget.
- **Idempotency comes only from `UNIQUE(wa_events.entity_id)`.** OCR and classification run before the write, so a redelivered message is processed again and only the final write is an upsert (§13.3). The audit push is only for `entity_type_id == 1`.
- **Media is handed over by file path, not bytes.** The bot writes to `media_store/` and the agent reads `local_path` from the same disk, falling back to `media_store/<basename>` (§5.1).
- **Media cleanup.** Per attachment the order is OCR, then S3 upload, then classify. `_upload_to_s3` retries 3 times (sleeps of 2 s and 4 s between failures, blocking the event loop). It returns `(s3_key, s3_url, marketplace_file_url)`. The local file is deleted afterwards if the upload succeeded **or** if the file lives in `media_store/` (so an S3 outage removes the only local copy). Files under `sellers/` (chat-dump replay) are deleted on success and never on failure. `ingest` also deletes any leftover attachment files in a `finally`, and a 6-hour loop purges `media_store/` files older than 5 days (§13.5).
- **Marketplace copy.** Only documents of channels whose entity slug is `marketplace-seller`, `marketplace-buyer` or `marketplace-shipment` get the parallel upload to the marketplace bucket. A failed copy is logged and leaves `marketplace_file_url` empty.
- **Delta summary.** The summary call receives only the new message plus a tail of up to 3 earlier messages of the day, yesterday's bullets as read-only context, and the open actions touched in the last 10 days (§6.4). It no longer regenerates over all of today's messages. If the LLM call fails, `summarize_batch` returns nothing and the response has `summary_updated=false`.

### 4.2 Gmail thread

1. Gmail, then Pub/Sub push, then `POST /api/gmail/pubsub`. The handler decodes the `historyId`, calls Gmail's History API for `messageAdded` since the last seen id, drops DRAFT and non-INBOX/SENT messages, and queues a fetch for the changed thread IDs. The Gmail watch is **registered at agent startup and auto-renewed every 6 days** (`_gmail_watch_renew_loop`; Gmail watches expire at 7). It needs `GMAIL_PUBSUB_TOPIC` (if empty, the watch is skipped). The polling loop exists but is disabled (the call is commented out), although the example configs still mention a Gmail poll interval. All Gmail calls use a **single `token.json` mailbox** (§5.5).
2. `gmail_client` fetches the thread, de-dupes Gmail's duplicate and inline-CID parts, strips quoted replies and footers. This module is unchanged from the baseline.
3. Per attachment: OCR, S3 upload (with the marketplace copy), then classify (email taxonomy). Shipment IDs use `SH-?\d{5,12}` from **stripped** subject plus body only; an ID proposed by the LLM that is absent from that text is dropped. Replies with no ID **inherit** the parent's (`shipment_ids_source: "inherited"`, one hop via `in_reply_to`). A further fallback copies the IDs of any earlier email in the same thread that has some; it also sets `inherited`. **verify** whether that fallback predates this branch (not diffed against `atharva`).
4. Upsert into `wa_events` (`event_source='email'`) and `wa_event_documents` (now with the OCR fields, `file_size` and `marketplace_file_url`). Each document goes through `link_document`, then a fire-and-forget marketplace sync. Email channels with entity slug `marketplace-shipment` are not eligible for clusters (they return "skipped") but are still synced to the marketplace table, without a cluster suggestion.
5. Regenerate the seller-level summary **and** one `shipment_summaries` row per SH ID found, only when the email's date classifies as `live` or `recent`; dump-age emails get no summary.

**Caveat on the email summary.** `_process_one` in `email_ingest.py` was edited to call the delta summariser, but `_process_batch` only calls `_process_one_with_inheritance`, and `_process_one` has no caller. The live email path therefore still calls the legacy full-day function, which `main.py` binds to `_generate_and_save_summary`. That wrapper runs `summarize_batch` once over **all of the day's messages** with no tail. The email summary is not incremental, and the delta code in `_process_one` is dead.

A Gmail thread is a `channels` row with `external_ref` = thread id (16 hex characters) and `status` = `live`, `recent` or `dump`.

### 4.3 Historical dump / replay
Upload `_chat.txt`, map senders to roles, then `POST /api/run/start` (batch classify and OCR, tracked in `processing_jobs`, polled). `POST /api/replay/day` builds summaries day by day in **delta batches of 3 messages**. Each batch calls `summarize_batch` with the 3 new messages, a tail of the 3 messages before them, and yesterday's summary as read-only context. Rolling state is read back from the database for each batch. The replay honours `processed_days` and reuses stored classification and OCR when `reprocess=true`. If the last batch returns nothing, the code falls back to one full-day summary. `POST /api/reclassify` rewrites category and sub_category in place without touching summaries or actions.

Changes since the baseline:
- Replays **never write marketplace rows or marketplace-bucket copies**. They still upload to the main bucket and still call `link_document`, so replayed documents form clusters.
- Chat dump dates are parsed with a per-file day-first or month-first detection (`_chat_is_month_first`; month-first if any date part exceeds 12, default day-first).
- `POST /api/transactions?seller=` is now a non-destructive catch-up: it re-runs `link_document` over every document whose `transaction_id` is NULL, oldest first, then refreshes the marketplace rows. It ignores `force`.

### 4.4 Pipeline order (important)
`OCR, then classify, then save, then link_document, then (asynchronously) marketplace sync and shipment suggestion, then summarize`. OCR comes first so the classifier can use extracted document types and fields. The OCR summary string passed to the classifier now carries snake_case document types (`weighbridge_full`, `eway_bill`, ...). The linking and suggestion steps operate on documents and never feed back into messages, summaries or actions.

### 4.5 Document linking, marketplace sync and shipment suggestion

After a document is OCR'd and stored, three rule-based steps run. None uses an LLM. The marketplace pushes shipments in; people confirm suggestions on the marketplace side.

```mermaid
flowchart TD
  DOC[wa_event_documents row<br/>after OCR and storage] --> LINK[link_document<br/>cluster into transactions<br/>seller and buyer groups only]
  LINK --> TX[(transactions<br/>+ wa_event_documents.transaction_id)]
  LINK --> SYNC[marketplace_doc_sync<br/>fire and forget, 20 s timeout]
  SYNC -->|upsert by file_url| MPD[(marketplace.mp_shipment_ocr_documents)]
  SYNC --> REF[shipment_matcher.refresh_for_doc<br/>one at a time, 60 s timeout]
  PUSH[Marketplace portal<br/>POST /api/marketplace/shipment] --> MSH[marketplace_shipments<br/>upsert by shipment_id]
  MSH --> REFS[shipment_matcher.refresh_for_shipment]
  UIMOVE[UI: move document between clusters<br/>PATCH /api/transactions] --> REFM[refresh both clusters]
  REF --> SCORE[Score cluster against<br/>candidate shipments]
  REFS --> SCORE
  REFM --> SCORE
  PARTIES[(parties, channel_parties<br/>from migrate_channels_parties.py<br/>and the Connect page)] --> SCORE
  SCORE --> SO[sales_order_matcher<br/>seller groups only]
  SCORE -->|suggested_shipment_id, confidence, signals| TX
  SCORE -->|recommended_shipment_id JSON list<br/>only where confirmed_shipment_id IS NULL| MPD
  SO -->|recommended_sales_order_id| MPD
  CLI[python shipment_matcher.py<br/>backfill CLI] --> SCORE
```

Step by step:
1. **Link.** `link_document` assigns the document to a transaction cluster of its channel (key match, then a 72-hour material heuristic, else a new cluster). It runs inline inside `save_message`, so the `/ingest` call waits for it. It applies only to channels with entity slug `marketplace-seller` or `marketplace-buyer` (§6.8).
2. **Sync.** `marketplace_doc_sync` writes one row per document into the marketplace database table `mp_shipment_ocr_documents`, keyed by the document's file URL, so marketplace staff can review and tag it. It runs only on live `/ingest` and on email, never on replay. It writes the row first and only then asks the matcher to refresh, so the sync cannot overwrite a fresh suggestion.
3. **Receive shipments.** The marketplace posts each shipment to `POST /api/marketplace/shipment`. The agent resolves the channel from the linked party (never by fuzzy name) and upserts `marketplace_shipments`, then schedules a re-score.
4. **Suggest.** `shipment_matcher` scores the cluster against the shipments the marketplace pushed for the channel's linked businesses and writes the best pick (or all tied picks) to `transactions` and to the marketplace row. Seller groups also get a sales-order suggestion from `sales_order_matcher`.
5. **Confirm.** A person confirms on the marketplace side. Reflow never writes the confirmation columns, and every suggestion write includes `confirmed_shipment_id IS NULL`, so a confirmation is never overwritten.

The whole path is additive. If the marketplace database host is empty, steps 2 and 4 are skipped and the rest of Reflow works unchanged.

---

## 5. Backend Architecture (Agent service deep dive)

### 5.1 Runtime model

The Python agent is **one uvicorn process, one asyncio event loop, one worker** (neither `start_agent.sh` nor the Docker entrypoint passes `--workers`). HTTP handlers, background jobs, Pub/Sub tasks, the media purge and the email housekeeping loops all share that loop. Coordination state is **module-level mutable memory**, not the database:

| State | Location | Used for | Lost on restart |
|---|---|---|---|
| `_replay_states`, `_full_run_states`, `_full_run_tasks`, `_txn_build_states` (keyed by seller id) | `main.py` | Progress shown by `/api/replay/status`, `/api/run/status`; cancel handle for full runs | Yes |
| `_fetch_email_state`, `_fetch_lock`, `_pubsub_last_history_id`, `_sse_subscribers` | `email_ingest.py` | Email fetch progress, "one fetch at a time", Gmail delta cursor, SSE fan-out to the UI | Yes |
| `_gemini_sem`, `_gemini_last_call`, `_gemini_blocked_until`, `_gemini_daily_quota_exhausted` | `document_extractor.py` | OCR rate limiting and circuit breaker | Yes (breaker resets on restart) |
| `_LLM` (Groq client), `_PROMPT_CACHE` (YAML prompts) | `classifier.py` | Singleton classifier client; prompts loaded once at import. The summarizer has its own prompt cache | n/a |
| `_seller_locks` | `link_document.py` | One `asyncio.Lock` per channel so two documents do not create duplicate clusters | Yes |
| `_cluster_locks`, `_background = Semaphore(1)`, `_pending` | `shipment_matcher.py` | Per-cluster lock, one background refresh at a time, strong references to tasks | Yes |
| `_pending` | `marketplace_doc_sync.py` | Strong references to sync tasks | Yes |
| `_mp_s3_pool = ThreadPoolExecutor(max_workers=4)` | `main.py` | Marketplace bucket copies | Yes |
| `lru_cache(64)` on `_chat_is_month_first` | `main.py` | Chat-dump date format detection | Yes |

Consequences: status endpoints read memory, not `processing_jobs` (the UI's status badges read `processing_jobs` directly, §13.2); running more than one worker would split this state and break polling, rate limiting, locking and SSE.

**Startup (`lifespan`):** create the MySQL pool (min 5, max 20, `autocommit=True`, session `time_zone` set to `+05:30`) → start `_media_cleanup_loop` → `seed_sellers_and_users` from `sellers/` → seed the default admin if `auth_users` is empty (password from `AUTH_PASSWORD`, **falling back to `changeme123`**) → start the email background tasks (30 s source-decay loop; Gmail watch register plus 6-day renew), now given four function references including `summarize_batch`. On shutdown the media loop is cancelled, then the pool closes. The startup step that seeded `prompt_templates` was removed; the seed now lives in `agent/migrations/000_seed.sql` (§6.6).

**Event-loop blocking:** `_upload_to_s3` (boto3) is called directly in `_classify_and_save` and `_save_classified`. It now blocks longer: up to 3 attempts with `time.sleep` of 2 s and 4 s between failures, plus a wait on the marketplace-bucket copy thread. PyMuPDF rendering (`_pdf_to_image_bytes`) and file reads in the extractor also run inline. Each stalls every other request while it runs. The email path wraps the upload in `run_in_executor`; the WhatsApp path does not. Gmail token refresh also uses an executor. `asyncio.to_thread` is used only for the media purge.

### 5.2 Module structure and dependencies

```mermaid
flowchart TD
  MAIN[main.py<br/>routes, pipeline, jobs, S3, graphs, audit]
  STORE[mysql_storage.py<br/>all SQL, pool]
  CLF[whatsapp_agent/classifier.py]
  SUM[summarizer.py]
  OCR[document_extractor.py<br/>+ shared Gemini client]
  PR[prompt_resolver.py]
  EM[email_agent/email_ingest.py]
  GC[email_agent/gmail_client.py]
  ECLF[email_agent/classifier.py]
  LINK[link_document.py]
  MSYNC[marketplace_doc_sync.py]
  SHM[shipment_matcher.py]
  SOM[sales_order_matcher.py]
  MSHP[marketplace_shipments.py]
  MAIN --> STORE
  MAIN --> CLF
  MAIN --> SUM
  MAIN --> OCR
  MAIN --> MSHP
  MAIN --> MSYNC
  MAIN --> SHM
  MAIN -->|register routes + inject callbacks| EM
  EM --> GC
  EM --> ECLF
  EM --> OCR
  EM --> STORE
  EM --> LINK
  EM --> MSYNC
  EM -.lazy import _upload_to_s3.-> MAIN
  STORE -.lazy.-> LINK
  STORE -.lazy.-> MSYNC
  MSYNC --> SHM
  SHM --> SOM
  MSHP --> SHM
  CLF -.lazy.-> PR
  SUM -.lazy.-> PR
  OCR -.lazy.-> PR
  PR --> STORE
```

The `main.py` and `email_ingest.py` cycle is broken by **dependency injection of function references**: `register_email_routes(app, _apply_and_save_summary)` and `start_background_tasks(apply_fn, generate_summary_for_shipment, _generate_and_save_summary, summarize_batch)` hand `main.py` functions to the email module, while `email_ingest` lazily imports `_upload_to_s3` back. This is why summary logic lives in `main.py` rather than `summarizer.py` (which only calls the LLM and applies reducers). `mysql_storage.save_message` lazily imports `link_document` and `marketplace_doc_sync`. The entity-graph builder in `main.py` now also uses `document_extractor.get_client()`.

### 5.3 Execution mechanisms

| Mechanism | Used by | Progress tracking | Cancellable | Survives restart |
|---|---|---|---|---|
| Inline in request | `/ingest` (including `link_document`), all reads, `/api/reclassify` | HTTP response | Client disconnect only | n/a |
| `asyncio.create_task`, no reference kept | audit push, Slack notify, `_run_replay`, `_build_transactions_task` | In-memory dicts plus `processing_jobs` row | No | No |
| `asyncio.create_task`, reference kept | `_run_full_categorization` (`_full_run_tasks`), marketplace sync and shipment-matcher refreshes (`_pending` sets), graph generation (module dicts) | In-memory dicts plus `processing_jobs` row for full runs | Full run only (`DELETE /api/run/stop`) | No |
| FastAPI `BackgroundTasks` | Gmail Pub/Sub handler, `_run_fetch_emails`, `_poll_known_threads` | `_fetch_email_state` | No | No |
| Long-lived loops | `_source_decay_loop` (30 s), `_gmail_watch_renew_loop` (6 d), `_media_cleanup_loop` (at startup, then every 6 h) | logs | Process exit | Restarted at boot |

The audit, Slack, replay and transaction-build tasks are created and dropped; asyncio holds tasks weakly, so an unreferenced task can in principle be garbage-collected mid-flight. The new marketplace tasks keep strong references.

### 5.4 Persistence layer

`mysql_storage.py` (≈1.7k lines) holds every SQL statement for the main database, via raw `aiomysql`. Every statement now reads `channels`, not `sellers` (§8.4). Properties that matter for design:

- **No transactions.** The pool is `autocommit=True`; `save_message` issues an explicit `commit()` that does nothing under autocommit. It runs: ensure channel, resolve actor, `SELECT name`, upsert `wa_events` (`ON DUPLICATE KEY UPDATE` on `entity_id`), `SELECT id`, `DELETE` child `wa_event_documents`, `INSERT` documents (now with `file_size` and `marketplace_file_url`). A crash between the delete and the inserts leaves an event with no documents. `wa_events.documents` is now always written NULL. `link_document` runs after the write connection is released, so its failure is printed and does not fail the message.
- **A redelivered message loses its cluster link.** Because documents are deleted and re-inserted on every write, `wa_event_documents.transaction_id` is lost for that message until `link_document` links it again.
- **Idempotency depends on the caller.** Live messages reuse the WhatsApp message id as `entity_id`, so re-delivery is an upsert. Replay and full run mint `uuid4().hex` per message, so re-running them duplicates rows. That is why a non-resume full run calls `clear_all_data(channel)` first, and why resume dedupes on `(timestamp, sender)`. `clear_all_data` still does not delete `transactions`, and full-run saves now reach `link_document`, so a fresh full run on an eligible channel can create new clusters while the old ones remain (read from code, not run).
- **Jobs table is a log, not a queue.** `processing_jobs` rows are written by `create_job` and `update_job`, and only the UI reads them (§13.2).
- **Pool pressure.** 20 connections shared by every concurrent task. Each non-admin classification adds up to 4 resolver queries. `summarize_batch` makes about 7 reads before its LLM call, and `get_seller_by_id` runs several times per message. The marketplace database uses its own small pool.
- Seller id types are inconsistent (`int` in `MessageIn` and some route params, `str` elsewhere), handled by `str()` casts at route boundaries. In the API vocabulary `seller_id` now means `channels.id`.

### 5.5 External dependencies and failure behaviour

| Dependency | Client | Failure behaviour (as coded) |
|---|---|---|
| Groq, classify | Singleton `ChatGroq` (`openai/gpt-oss-120b`, overridable by `GROQ_CLASSIFY_MODEL`, temp 0, `max_tokens` 1024, JSON mode) | No explicit timeout or retry in code (library defaults apply, see §3.4 **verify**). Any exception makes the message saved as `OTHER`, confidence 0, `error` field set. **A Groq outage silently produces `OTHER` rows**, not failures. Empty text with no attachment returns `OTHER` (confidence 1.0) without a call. |
| Groq, summarize | New `ChatGroq` per call (`max_tokens` 4096, no JSON mode) | `summarize_batch` catches the exception, prints `[summarize_batch] ... LLM failed`, and returns nothing (live response: `summary_updated=false`). Exceptions inside the apply step still reach the `except` in `/ingest`. Unparseable output gives `parsed = {}`, so a summary is still written with carried-forward bullets and nothing new. |
| Gemini OCR | `google-genai` through `get_client()`: Vertex when `VERTEX_CREDENTIALS` is set, else API key. Calls use `temperature=0` | Up to 6 attempts; 429 triggers exponential backoff (30 s up to 120 s, plus jitter); a "daily quota" 429 trips a process-wide breaker so all later OCR returns `Unreadable` until restart. |
| S3 (main bucket) | boto3, created lazily | Up to 3 attempts (2 s then 4 s sleeps). If all fail the attachment is saved without `s3_key`, **and the local file is still deleted when it lives in `media_store/`**. |
| S3 (marketplace bucket) | boto3, 4-thread pool | Failure is logged; `marketplace_file_url` stays empty. |
| MySQL main | aiomysql pool | No retry. |
| Marketplace MySQL | Separate aiomysql pool (min 1, max 3, connect timeout 5 s) | Document sync wrapped in a 20 s timeout; matcher refresh 30 s inside the sync and 60 s as a background job. Failures are printed and never block ingest. |
| Audit API / Slack | `httpx`, 10 s / 5 s | Errors logged (audit) or swallowed (Slack). |
| Gmail | Hand-rolled REST via `httpx`, **one `token.json`** | Token refresh serialised by a thread lock. The agent never reads `user_gmail_tokens`, so server-side ingestion is **single-mailbox** even though the table and UI connect flow are per-user. |

### 5.6 Concurrency controls

| Control | Scope | Effect |
|---|---|---|
| `_gemini_sem = Semaphore(1)` plus a 7 s minimum gap | Whole process | Caps OCR at about **8 to 9 documents per minute**, whatever `OCR_CONCURRENCY` says. The comment in the code still describes the Gemini free tier, and the limiter applies on Vertex too. A live message with an attachment waits behind any batch OCR. The email path adds a 120 s timeout per attachment. |
| `Semaphore(OCR_CONCURRENCY)` (default 10) | One `extract_documents_batch` call | Ineffective: every task then queues on the single-slot semaphore. |
| `Semaphore(CLASSIFY_CONCURRENCY)` (default 20) | One `classify_messages_batch` call | Real parallelism for Groq. |
| `_fetch_lock` | All email fetches | One fetch pipeline at a time. A silent (Pub/Sub-triggered) fetch that finds the lock held **returns without queuing**; its thread ids are dropped. The Pub/Sub handler also skips when a fetch is already marked running. |
| `_full_run_tasks` | Per seller | A second full run returns 409. |
| `_txn_build_states` | Per seller | Second catch-up build rejected. |
| `link_document._seller_locks` | Per channel | Serialises clustering for one channel. |
| `shipment_matcher._cluster_locks`, `_background = Semaphore(1)` | Per cluster, and process-wide | One background suggestion refresh at a time. |
| **None** | Summary generation, `/ingest` as a whole | Concurrent messages in one chat race on the summary row. With delta summaries the race is a lost update: two messages each read the same saved bullet list and the later write overwrites the other's new bullets (read from code, not reproduced). |

### 5.7 Gmail ingestion mechanics (beyond §4.2)

- The History cursor `_pubsub_last_history_id` is **in memory**. After a restart the first notification uses its own `historyId` as the start point, so changes before it are not fetched (per Gmail History API semantics: records after `startHistoryId`).
- The cursor is advanced before the History call is checked; on an API error (or any exception) the handler falls back to `_poll_known_threads` (all known threads, 5 in parallel; reads `channels.external_ref`).
- `_source_decay_loop` runs every 30 s: one aggregate query joining `channels` to `wa_events`, then re-labels each email channel `live` (age 0 d), `recent` (<=30 d) or `dump`, writes `channels.status`, and pushes `source_changed` over SSE. Cost grows with total event count. **verify** the age boundary: the pool session time zone is IST while `wa_events.created_at` holds UTC, so `DATEDIFF(NOW(), MAX(created_at))` may shift by 5.5 h. Run `SELECT NOW(), UTC_TIMESTAMP(), MAX(created_at) FROM wa_events WHERE seller_id = <live email channel>;`.
- SSE (`/api/email-events`): per-subscriber `asyncio.Queue(maxsize=100)`; a full queue evicts that subscriber. A heartbeat is sent every 30 s.
- Per the DevOps doc, email ingestion is reportedly off in production (`GMAIL_PUBSUB_TOPIC` unset). **verify** with the production config.

---

## 6. Agent Orchestration

### 6.1 What kind of "agent" this is

Reflow is a **deterministic pipeline of single-shot LLM calls driven by application code**. It is not an autonomous tool-using agent. There is no tool-calling loop, planner or agent memory. LangChain is only a thin client (`ChatGroq`), and the Gemini OCR call uses `google-genai` directly. Two principles hold the design together:

1. **Stateless LLM, stateful database.** Every call rebuilds its context from MySQL (yesterday's bullets, today's bullets with ids, open actions with ids, resolved-today). Nothing persists in the model. The context is deliberately narrow: a delta batch, a short tail, and bounded history (§6.4).
2. **LLM proposes, code disposes.** The model returns a patch (new, updated, resolved) and Python validates and merges it. The model's carry-forward arithmetic is never trusted.

The document linking, shipment suggestion and sales-order suggestion steps added on this branch use no LLM at all (§6.8).

### 6.2 Roster

| Role | Model | Input | Output contract | Guardrails |
|---|---|---|---|---|
| **Extractor** | Gemini 2.5 Flash, `temperature=0` | Image, or PDF page 1 rendered at 2x (raw PDF if blank or encrypted), or spreadsheet text capped at 8,000 chars | `{document_type, fields{}, line_items[], summary, ocr_content}`. `document_type` is a snake_case enum of 23 values: 21 document types plus `other` and `unreadable` (§9). `fields` use a canonical key list (kg, INR, dd/mm/yyyy) | mimetype re-sniffed from magic bytes; `json_repair`; typed `Unreadable` fallback. **Only the first PDF page is read.** |
| **Classifier (WhatsApp)** | Groq gpt-oss-120b | `Message: ...` plus attachment lines carrying an OCR summary | `{category, sub_category, extracted_data, confidence}` | Category allow-list, else `OTHER`; sub-category promotion; `json_repair`. Ride categories no longer exist and are coerced to `OTHER`. |
| **Classifier (email)** | Groq | `Sender / Subject / cleaned body` plus attachments | Email taxonomy | Own module; **does not call the prompt resolver**; shipment ids regex-gated, not taken from the LLM. |
| **Summarizer** | Groq | The **new batch** (1 message live, 3 in replay), a tail of up to 3 earlier messages, up to 30 bullets of the previous day (read-only), the last 30 of today's bullets, open actions touched in the last 10 days, resolved-today, optional shipment scope | `new_/updated_summary_bullets`, `new_/updated_actions`, `resolved_action_ids` | Python reducers and id validation (§6.4). |
| **Entity graph builder** | Gemini 2.5 Flash, one call | Raw message text, <=120k chars | `{nodes, edges}` JSON in `seller_entity_graphs` | See §7. Uses the shared Gemini client. |
| **Timeline graph builder** | **None, deterministic** | `summaries`, `pending_actions`, `summary_action_links` | Columns, action nodes and edges JSON in `seller_graphs` | See §7. Link rows come from an offline Gemini backfill script. |
| **Document linker** (replaces the rule-based transaction builder) | **None, rules** | One document's invoice, vehicle, e-way bill, SH id and material, plus the channel's active clusters | `transactions` rows and `wa_event_documents.transaction_id` | Three tiers, per-channel lock, only for `marketplace-seller` and `marketplace-buyer` channels (§6.8). |
| **Shipment matcher** | **None, edit-distance scoring** | A cluster's plates, quantities and text, plus candidate rows of `marketplace_shipments` | Suggestion columns on `transactions` and `recommended_shipment_id` in the marketplace table | Weighted score, minimum 0.15, tie-break from human confirmations (§6.8). |
| **Sales-order matcher** | **None, scoring** | A seller-group cluster and open rows of `mp_sales_order` | `recommended_sales_order_id` in the marketplace table | Weighted score, minimum 0.40 (§6.8). |

The old rule-based **transaction builder** is gone. It read up to 20,000 messages and grouped them by overlapping vehicle, e-way bill or SH id, with a fixed lifecycle precedence. The agent no longer computes a lifecycle: `_compute_lifecycle` is still defined in `main.py` and has no caller. The replacement is the incremental document linker, which runs at ingest. `POST /api/transactions` now only runs a catch-up over documents with no cluster (§4.3).

The classifier is **effectively context-free**: every call site (`/ingest`, replay, full run) passes `context=""`, so it sees one message and its OCR summary, not the thread. Its `confidence` is returned but never read downstream.

### 6.3 Per-message pipeline and state flow

```mermaid
flowchart LR
  IN[Message + attachments] --> OCR[Extractor<br/>serialised, 1 call / 7s]
  OCR -->|doc type, ids, qty, rate as text| CLF[Classifier]
  OCR --> S3[(S3 + optional marketplace copy,<br/>then delete local file)]
  CLF -->|category, sub_category, extracted_data| SAVE[(wa_events + wa_event_documents)]
  SAVE --> LINK[link_document]
  LINK --> TX[(transactions)]
  LINK -.async.-> MSYNC[Marketplace sync +<br/>shipment suggestion]
  SAVE --> CTX[Build delta context from DB<br/>batch + 3-message tail]
  CTX --> SUM[Summarizer]
  SUM -->|patch JSON| RED[Reducers + validators]
  RED --> APPLY[Apply actions to DB]
  APPLY --> SS[(summaries, pending_actions,<br/>action_history)]
  APPLY --> SIDE[Audit push, Slack]
```

OCR runs first and is passed to the classifier as a flat string, e.g. `sales_invoice, Invoice #123, SH 456, Vehicle KA01..., 42/kg`. Classification is skipped or cached when `msg_cache` already holds the same stripped text and no OCR result exists (replay with `reprocess`). The cache key is text only, so identical short messages ("ok") reuse one classification across senders and dates. The summary row is saved without the `pending_actions` list; `GET /api/summary` re-attaches it from the table. `summary_action_links` is not written by this path.

### 6.4 Summarizer protocol (propose, then dispose)

**Prompt assembly**, in order: seller, date, `Messages today: <count>`, optional `SCOPE: shipment X ONLY`, `YESTERDAY'S SUMMARY (read-only reference)`, `TODAY'S SUMMARY SO FAR`, `OPEN ACTIONS`, `RESOLVED TODAY (do NOT re-create these)`, `RECENT CONTEXT (already summarised)`, `MESSAGES TO PROCESS NOW`, then the instruction to answer with the JSON object only.

| Constant | Value | Meaning |
|---|---|---|
| `SUMMARY_TAIL_MSGS` | 3 | Earlier messages of the day shown as context |
| `SUMMARY_HISTORY_DAYS` | 1 | Only the single most recent earlier day is passed |
| `MAX_HISTORY_BULLETS` | 30 | Cap on prior-day bullets in the prompt |
| `_PROMPT_BULLETS_CAP` | 30 | Cap on today's bullets shown (the saved row keeps all) |
| `SUMMARY_ACTIONS_DAYS` | 10 | Open actions are shown only if updated or created in the last 10 days |
| OCR snippet | 500 chars | Per attachment in the message block |

Each day's saved summary now holds only that day's bullets. The old seeding of today's bullets from yesterday was removed. The shipment path still passes the unfiltered action list and has no tail. Roles from `members.json` are appended as `[role]` tags only on the replay path.

**Reducers in `generate_summary`:**
- Resolved ids: union of today's saved and the LLM's, de-duplicated by id.
- Updated actions: merged by id (the LLM wins), **excluding anything resolved**.
- New actions: de-duplicated by `(type, description, reference)`, excluding any id that is updated or resolved; missing ids get a UUID.
- Bullets: apply `updated_summary_bullets` by id, append `new_summary_bullets` with fresh ids. If there were no prior bullets and the model put content in `updated`, promote it to new.

**Apply step in `_apply_and_save_summary`:**
- Resolutions and updates are accepted **only for ids currently open in the DB** (the unfiltered open list, not the 10-day window), which blocks hallucinated ids.
- New actions pass a fingerprint `(type, set of SH/DN ids found in description+reference)`, or `(type, reference)` when no id is present. A match against an already-open action of the same `source` or within the batch is dropped.
- Bullets are de-duplicated by id, and by lower-cased text when they have no id.
- Every resolution sets `resolved_by='llm'` on the action and writes an `action_history` row (event, reason, business date). The history table has no actor column.
- **Ordering differs by path.** The WhatsApp and email seller path applies *resolve, then update, then create*, so an action created and resolved in the same batch loses its resolution (it was not yet open). The shipment path applies *create, then update, then resolve*, so it survives. The same input can produce different action states depending on the path.

### 6.5 Orchestration modes

| Mode | Driver | OCR | Classify | Summarize | Notes |
|---|---|---|---|---|---|
| **Live** `/ingest` | Per message, synchronous | Inline | Inline, `context=""` | `summarize_batch` with this message plus a 3-message tail, seeded from today's saved summary | Prompt size is bounded. The code still reads all of today's messages from the DB each time, only to slice them. |
| **Replay day** `_run_replay` | Background task per (seller, date) | From dump, or cached | Per message, serial | **Delta batches of 3**, each with a 3-message tail; state is read back from the DB per batch | Three sub-modes: no dump (messages already in DB), dump but already classified, or parse and classify. `reprocess` reuses stored classification and OCR. If the last batch returns nothing, one full-day summary is run. |
| **Full run** `_run_full_categorization` | Background task, one per seller | All attachments first (rate-limited) | Parallel (`CLASSIFY_CONCURRENCY`) in batches of `MESSAGE_BATCH_SIZE` (default 50); saved serially | None, summaries come later via replay | Fresh run wipes seller data; `resume` skips by `(timestamp, sender)`. `save_message` still calls `link_document`; no marketplace sync. |
| **Email fetch** `_run_fetch_emails_inner` | Pub/Sub or manual | Per attachment | Per email message | Seller summary (**full day**, see §4.2 caveat) plus **one shipment summary per SH id found** | Global lock; ids validated and inherited along reply chains |
| **Shipment summary** `generate_summary_for_shipment` | Called by email path or `/api/summary/generate-for-shipment` | n/a | n/a | Rolling batches of 3 over **all of the day's scoped messages**, seeded with the existing summary | `force` deletes the shipment summary and its actions first. Unchanged from the baseline. |
| **Reclassify** | `POST /api/reclassify` | n/a | Sequential over all messages | None | Updates category in place only |
| **Transaction catch-up** `_build_transactions_task` | `POST /api/transactions?seller=` | n/a | n/a | None | Links documents with `transaction_id IS NULL`, oldest first, then refreshes the marketplace rows |

**Shipment scoping details.** Messages are matched on `metadata.shipment_ids`. If none match, the code **falls back to all messages for the date**, which can produce a summary about the wrong scope. Open actions are filtered by SH/DN id substrings and attached to `seller_ids[0]`, the first seller in the request, rather than to the shipment.

**Cost shape.** Per live WhatsApp message: up to 1 Gemini call (OCR) per attachment, 1 Groq classify and 1 Groq summarize with a bounded prompt, plus database work for linking. The live WhatsApp path is now linear in the number of messages. The email seller summary still sends the whole day's messages in one call per update. Per email update touching *k* shipments with *n* scoped messages today: about *k* x ceil(n/3) summarizer calls, because each regeneration restarts at message 0.

### 6.6 Prompt layer

Built-in prompts: `whatsapp_agent/prompts*.yml` selected by `prompt_map.yml` per entity-type slug. The map now has 7 entries: marketplace-seller, marketplace-buyer, marketplace-transporter and `epr-vendor-po` and `default` use `prompts.yml`; `marketplace-internal` uses `prompts_internal.yml`; `marketplace-product` uses `prompts_product.yml`. The `travel` entry and `prompts_travel.yml` were removed, so a travel entity falls back to the `default` prompt. The email summarizer uses root `prompts.yml` when the slug is `marketplace-shipment`; the extractor uses root `prompts.yml` (`extractor.system_prompt` and `excel_prompt`), which was fully rewritten (the unused per-document-type prompt blocks were deleted).

Per-user overrides go through `resolve_prompt(template_slug, user_id, seller_id, entity_type_id)`: group, entity, user default, then template defaults. A saved `raw` string is returned verbatim, otherwise `{{var}}` values are rendered.

| Role | Slug resolved at runtime | Seeded by | Applies when |
|---|---|---|---|
| Classifier | `classifier` | `agent/migrations/000_seed.sql` (template id 1) | Non-admin owner only |
| Summarizer | `summarizer` | `000_seed.sql` (id 2) | Non-admin owner only |
| Extractor | `document_ocr` | `000_seed.sql` (id 3) | Non-admin owner only |

The code-side seed (`_seed_prompt_templates`, which wrote `classifier-<file>` slugs) was deleted. The three system templates are now inserted (`INSERT IGNORE`) by `000_seed.sql`, which `migrate_db.sh` applies **only to a new, empty database**. The runtime slugs therefore match the seeded slugs on any database created that way.

**Consequence (read from code, not exercised).** If those rows exist, `resolve_prompt` returns a non-empty string for every non-admin owner even with no override, because it renders the template's `base_template`. Non-admin users then always get the single seeded classifier text (marketplace-seller style categories, not the per-entity-type YAML), the seeded summarizer text (old wording, unaware of the `YESTERDAY'S SUMMARY`, `RECENT CONTEXT` and `MESSAGES TO PROCESS NOW` sections) and the seeded OCR text (the old extractor prompt with Title-Case types, no empty-versus-full weighbridge rule and no `line_items`). Admin and legacy flows use the YAML prompts.

**verify** Run `SELECT id, slug FROM prompt_templates;` on each deployed database. If the three rows are missing (an older database), the resolver returns an empty string and the built-in prompt is always used. If they exist, the paragraph above applies.

Overrides also **do not reach batch paths**: `classify_messages_batch` and `extract_documents_batch` call the classifier and extractor without owner, seller or entity ids, so full runs always use built-in prompts. The email classifier and email OCR never consult the resolver. The shipment summary path passes no owner either, although `generate_summary` looks the owner up from the seller when it is numeric.

### 6.7 Guardrails and known logic gaps

- **Lifecycle is no longer computed.** New clusters are created with `lifecycle_stage='documents'` and `status='active'`, and nothing in the agent updates the stage afterwards. `_compute_lifecycle` is dead code. The marketplace document-type map handles both snake_case and Title-Case document types because old rows still hold Title-Case values. **verify** the mix with `SELECT doc_type, COUNT(*) FROM wa_event_documents GROUP BY doc_type;` (old rows and non-admin rows that use the seeded OCR prompt can still be Title-Case).
- **Extractor error shapes are inconsistent.** "File not found", "unsupported type" and Excel errors return `{"doc_type": "other", "raw_text": ...}`, but the caller reads `document_type` and `summary`, so those results lose their type and text. The code-side fallback emits Title-Case `Unreadable` while the new prompt's value is lowercase `unreadable`; both appear in data.
- **No output versioning.** Nothing records which prompt or model produced a classification or summary, and the resolver's source and version debug line is commented out.
- **Prompt and output logging.** `summarizer.py` prints the full user prompt and the parsed JSON on every call, including names, phone numbers and invoice data. The prompt now also contains the tail and prior-day bullets.
- **Stop leaves a stale job row.** `DELETE /api/run/stop` cancels the task, but cancellation bypasses `except Exception`, so the `processing_jobs` row stays `running`. A replay that is skipped because the day is already processed leaves a stale row too (§13.2).
- **Classifier failures look like real `OTHER` rows** (§13.8).

### 6.8 Document clustering and suggestion engines

Four modules work on documents after OCR. **None of them calls an LLM.** The only model-produced input is the Gemini OCR output stored on `wa_event_documents`. They never read or write summaries, actions or graphs.

#### Document linker, `link_document.py`

Purpose: the documents of one load arrive as separate attachments. The linker groups them into one `transactions` row (a "cluster"), recorded as `wa_event_documents.transaction_id`.

| Item | Value |
|---|---|
| Runs | Inline at the end of `save_message` (WhatsApp live, replay and full run) and in `email_ingest` for email. A catch-up path (`POST /api/transactions`) re-runs it for documents with no cluster. It runs only if at least one of invoice, vehicle, e-way bill, SH id or material was extracted. |
| Eligible channels | Entity slug `marketplace-seller` or `marketplace-buyer`. Others return "skipped". |
| Concurrency | One `asyncio.Lock` per channel; the attach step uses `SELECT ... FOR UPDATE`. |
| Time basis | `received_at` is converted to naive UTC (a fix for a tz-aware comparison error that had left some QC reports without a cluster). |

Tiers (the first hit wins):

| Tier | Rule | Result |
|---|---|---|
| 1, exact key | Any normalised invoice number, vehicle number, e-way bill or SH id equals a key on an active cluster of the same channel whose `anchor_ts <= received_at`. Candidates are `status='active'` with `lifecycle_stage` not in `completed`, `settled`, `cancelled`, newest anchor first. Normalisation keeps only `0-9A-Z` (`DL-1-MA-1745` equals `DL1MA1745`). Cluster keys include the JSON arrays `sh_ids` and `vehicle_numbers`. | `matched` |
| 2, heuristic | Same normalised material and the cluster's `anchor_ts` within **72 hours** before `received_at`. Only when the document carries no invoice, SH or e-way bill key (a vehicle number alone does not block it). | `heuristic`, recorded as `attached_by` with `matched_on: [material, recency]` |
| 3, create | New `transactions` row: `transaction_id = uuid4().hex[:16]`, `lifecycle_stage='documents'`, `status='active'`, anchored on the strongest key present (invoice, then SH id, vehicle, e-way bill, else orphan), `anchor_ts = received_at`. | `created` |

Known limit (read from code): the cluster side of the e-way bill key is always an empty set, so an e-way bill number on a document never matches an existing cluster in tier 1.

#### Marketplace document sync, `marketplace_doc_sync.py`

| Item | Value |
|---|---|
| Target | Marketplace table `mp_shipment_ocr_documents`, one row per document, matched by `file_url` (`COALESCE(marketplace_file_url, s3_url)`). UPDATE if present, else INSERT. |
| Runs | Fire-and-forget after `save_message` on live `/ingest` (`sync_marketplace=True`) and for all email documents. Replays never sync. Re-runs after a re-link or a UI move (`update_cluster`). |
| Eligible channels | Entity slug `marketplace-seller`, `marketplace-buyer`, `marketplace-shipment`. Disabled when `MARKETPLACE_DB_HOST` is empty. Skipped if the document has no file URL. |
| Columns written | 15, among them `file_url`, `file_name`, `file_size`, `mime_type`, `doc_type` (mapped to the marketplace enum, for example `FULL_WEIGHBRIDGE`, `EMPTY_WEIGHTBRIDGE`, `SELLER_INVOICE`, `SELLER_EWAY_BILL`, `TRUCK_FRONT_PHOTO`, `LR_COPY`; unknown types go as UPPER_SNAKE), `ocr_fields` (full Gemini field map), `seller_id` and `buyer_id` (stakeholder party ids through `channel_parties`), `document_cluster_id` (our `transaction_id`), `recommended_shipment_id` (JSON list), `recommendation_confidence`, `mobile_number`, `sent_by`, `channel`, `sent_at`. |
| Never written by Reflow | `confirmed_shipment_id`, `confirmed_doc_type`, `updated_at`, `updated_by`, `is_tagged`. |
| Timeouts | 20 s for the sync, 30 s for the matcher refresh it triggers. Own pool, min 1, max 3. |

#### Shipment matcher, `shipment_matcher.py`

Purpose: WhatsApp documents rarely carry a usable SH number (the extractor had read sales-order numbers as `sh_id`, so the document's own SH id is ignored). Each cluster is scored against the shipments the marketplace pushed.

| Item | Value |
|---|---|
| Triggers | (1) a document is synced or re-linked; (2) a shipment is received (re-scores clusters that already suggest it, plus clusters in the window around it); (3) a document is moved between clusters in the UI (both clusters re-scored in sequence); (4) CLI `python shipment_matcher.py [--dry-run] [--channel ID] [--group buyer|seller|all]` (default buyer). Background jobs run one at a time (`Semaphore(1)`) with a 60 s timeout each. |
| Scope | Buyer groups (`marketplace-buyer`): shipments matched on `buyer_id_mp`, name signal is the shipment's `seller_name`, window from 15 days before to 2 days after the cluster's first document. Seller groups (`marketplace-seller`): matched on `seller_id_mp`, name signal is `buyer_name`, window 15 days before to 7 days after, plus a name fallback for shipments with no seller id, plus a sales-order suggestion. Other groups are out of scope and an earlier suggestion is withdrawn. |
| Party requirement | The channel needs a linked party of the right type for the environment (`parties.source` is `stakeholders` for prod, `stakeholders_stage` for stage; `MARKETPLACE_ENV` must be `stage` or `prod`). |
| Candidates | `marketplace_shipments` rows for the linked party ids with `received_at` (IST) inside the window around the first document (`created_at` is UTC; the code adds 5 h 30 min). Removed: statuses `cancelled`, `canceled`, `rejected`, `completed`, `order_completed`, `closed`, `delivered`; shipments the marketplace's own `mp_shipment.status` marks closed; shipments already fully tagged by people (buyer groups: `FULL_WEIGHBRIDGE` and `GOODS_DELIVERY_NOTE`; seller groups: `SELLER_INVOICE` and `SELLER_EWAY_BILL`), unless one of this cluster's own documents is tagged to it. |

Score: a weighted sum of four signals, each between 0 and 1, rounded to 2 decimals.

| Signal | Weight | Definition |
|---|---|---|
| Vehicle | 0.60 | Best similarity of the shipment's canonical plate to any plate on the cluster. OCR confusions (I/1, O/0, Z/2, S/5, B/8) are fixed by position on Indian plates (2-letter state, 1-2 digit RTO, 0-3 letter series, 4 digits). |
| Quantity | 0.20 | 1 at 0 % difference between a document weight and the shipment kg, falling linearly to 0 at 10 %. A shipment quantity under 100 is also tried times 1000 (sent as tonnes). Debit notes, credit notes, payment advices and payment receipts are excluded. |
| Counterparty name | 0.15 | Seller name (buyer groups) or buyer name (seller groups): best similarity to any run of one word fewer to one word more in the cluster's `raw_text` plus `ocr_content`. M/S, THE and legal suffixes (PVT, PRIVATE, LTD, LIMITED, LLP, CO, COMPANY, CORP, CORPORATION, INC, OPC) are dropped; spaces are ignored. |
| Material | 0.05 | 1 if any material word of length 3 or more (minus SCRAP, MATERIAL, WASTE, AND, THE, OF) overlaps. |

Similarity is `1 - Levenshtein / max(length)`, and it counts as 0 below **0.80**. It is pure edit distance with no embeddings.

| Decision | Rule |
|---|---|
| No suggestion | Top score below **0.15** (`no_match`). |
| One best | That shipment; confidence equals the score. |
| Tie on the best score | Tie-break by what people already confirmed in the marketplace table: a shipment that already has the same document (same marketplace type and invoice number) confirmed wins, with confidence `max(score, 0.85)` when exactly one; otherwise shipments with a different document of the same type already confirmed are dropped; all remaining ties are suggested together, best first (newest shipment created at or before the documents, else newest in the window). If all are excluded, `all_have_similar_document` and no suggestion. |
| Outputs | On `transactions`: `suggested_shipment_id` (best pick), `suggestion_confidence`, `suggestion_signals` JSON (first document time, plates, document quantities, top-10 candidates with per-signal parts, `result`, `chosen`, `shipment_ids`, `tiebreak`, and `sales_order` for seller groups), `suggested_at` (UTC). In the marketplace table: `recommended_shipment_id` as a JSON list (best first) and `recommendation_confidence`, on every unconfirmed row of the cluster, written only when the value changed. |
| Shown confidence | The shipment's confidence if a shipment is suggested, else the sales order's confidence if only an order is suggested (seller groups), else NULL. |
| Leaving scope | The earlier suggestion is withdrawn. Seller clusters clear shipment, confidence and sales order together. |

#### Sales-order matcher, `sales_order_matcher.py`

Called only from the shipment matcher for `marketplace-seller` clusters. It never raises into the shipment flow, and it is disabled when `MARKETPLACE_DB_HOST` is empty.

| Item | Value |
|---|---|
| Candidates | Rows of marketplace `mp_sales_order` for the channel's seller party ids, joined to items, created from **10 days before** to **1 day after** the first document (IST). Excluded statuses: CLOSED, REJECTED, CANCELLED, CANCELLATION_REQUESTED, COMPLETED, FULFILLED, DELIVERED. Items are aggregated per order. |
| Enrichment | Drop address (city and pincode) from the stakeholders database; buyer name from `mp_recycler_details` and stakeholders, falling back to our `parties`, then to the `buyer_name` on one of the order's shipments. If stakeholders is not readable, the location or buyer signal is 0. |
| Weights | Buyer name **0.40** (same fuzzy match as the shipment matcher), material **0.25** (an HSN code of an order item found as a token of 4 or more digits in the text, or item-name word overlap), quantity **0.20** (1 at 0 % difference falling to 0 at 10 %; **0.5** when the document is smaller than the order, "one truck of several"; 0 when larger; an order quantity under 100 is also tried as tonnes), drop location **0.15** (1 when the 6-digit drop pincode is in the text, 0.5 when only the city is). |
| Decision | Best score below **0.40**: no order. One best: that order, confidence equals the score. Ties: all tied orders, the order of the cluster's suggested shipment first, then the newest created before the documents, then newest first. |
| Output | `recommended_sales_order_id` (JSON list, best first) on unconfirmed marketplace rows; the breakdown is kept in `transactions.suggestion_signals.sales_order`. It does not write `recommendation_confidence`. |

**verify** The marketplace-side definition of `mp_shipment_ocr_documents` (including `recommended_sales_order_id`, which has no migration file in this repo). Migration `011` converts `recommended_shipment_id` to a JSON list in the marketplace database, which the marketplace team must provide.

#### Channel and party links (`migrate_channels_parties.py`)

All of the above depends on links between channels and marketplace businesses, kept in `parties` and `channel_parties` (§8.4). The CLI `python migrate_channels_parties.py [--env prod|stage] [--tunnel-port N] [--relink] [--link-marketplace] [--dry-run]` is idempotent and not scheduled. It reads `vendor_details` (party type seller) and `customer_details` (party type buyer) from the stakeholders database where `business_vertical` is `Open Marketplace` or `Marketplace` and `status` is `COMPLETED`, `DRAFT` or `IN_REVIEW`, and upserts them into `parties` (`source` = `stakeholders` for prod, `stakeholders_stage` for stage; each run touches only its own source). Parties of that source that left scope are deleted together with their links. `--relink` (prod only, one-off) moves existing links to the party with the same normalised business name within the `Open Marketplace` vertical. `--link-marketplace` (prod only) links live channels still without a link by party id and normalised name within the `Marketplace` vertical. `--tunnel-port 0` means a direct connection from the production server; a non-zero port expects an SSH tunnel. Name matching in the CLI is exact after normalisation, with no edit distance. Links can also be made by hand: the UI routes `GET /whatsapp/api/parties` and `GET|POST|DELETE /whatsapp/api/channels/[id]/parties` back the Linked Business card and picker (manual links are stored with `match_method='manual'`).

---

## 7. Knowledge Graph Architecture

### 7.1 What exists, and what it is not

Reflow ships **two independent graph views per seller**. Each is built on demand, stored as one cached JSON document, and drawn in the browser. Neither is a graph database or a queryable knowledge graph: there is no graph store, no ontology, no traversal or query API, no embeddings, and no entity identity that persists across sellers or rebuilds. Nothing else in the pipeline reads them (the classifier and summarizer never consult a graph); only the two UI pages do. The one real cross-conversation join in the system is the regex-gated shipment id (§4.2). The cluster-to-shipment suggestion (§4.5) is a second cross-conversation link, derived by fuzzy score. Both are outside this section's graphs.

| | **Timeline graph** ("graph") | **Entity graph** ("graph2") |
|---|---|---|
| Question it answers | What was raised and resolved, and when? | Who and what is involved, and how are they related? |
| Built from | `summaries` JSON, `pending_actions`, `summary_action_links` | Raw `wa_events.message_text` |
| LLM at build time | **No** (deterministic) | **Yes**, Gemini 2.5 Flash, one call |
| Node types | summary bullet, action | person, org, concept, place, product, event, other |
| Edge types | `raises`, `resolves` | Free-text verb phrase from the LLM |
| Storage | `seller_graphs` | `seller_entity_graphs` |
| Agent API | `POST /api/graph/generate`, `GET /api/graph/status` | `POST /api/graph2/generate`, `GET /api/graph2/status` |
| Page | `/whatsapp/seller/[id]/graph` | `/whatsapp/seller/[id]/graph2` |
| Rendering | Date columns, positions computed in the browser | Canvas 2D force-directed layout in the browser |

Comments in `main.py` (the "LLM-generated knowledge graph" header, the `/api/graph/generate` docstring, the entity builder's "read all summaries", and "from live summarizer or backfill" next to the link query) are stale. The code above is what runs. `docs/README.md` agrees that `summary_action_links` is filled only by the backfill script.

### 7.2 Data flow

```mermaid
flowchart LR
  subgraph Sources
    EV[(wa_events)]
    SM[(summaries)]
    PA[(pending_actions)]
    SAL[(summary_action_links)]
  end
  BF[backfill_summary_links.py<br/>manual CLI, Gemini] -->|writes| SAL
  SM --> BF
  EV --> GB2[Entity builder<br/>Gemini, 1 call]
  SM --> GB1[Timeline builder<br/>deterministic]
  PA --> GB1
  SAL --> GB1
  GB1 --> T1[(seller_graphs.data)]
  GB2 --> T2[(seller_entity_graphs.data)]
  T1 --> AG[Agent /api/graph/status]
  T2 --> AG2[Agent /api/graph2/status]
  AG --> NX[Next.js /api/graph*<br/>session + owner check]
  AG2 --> NX
  NX --> PG[Browser pages<br/>poll every 3 s while generating]
```

Both tables share one shape: `seller_id` (primary key, so **one graph per seller, overwritten on rebuild**; it holds the channel id and has no foreign key), `data` (`mediumtext` JSON), `status`, `error`, `generated_at`, `updated_at`.

**Build lifecycle (same for both):** `POST .../generate` upserts the row to `generating` and starts an `asyncio` task, tracked in an in-memory dict that gives an "already generating" guard; the task ends in `ready` or `error` (message truncated to 1,000 chars). Status values the API returns: `empty` (no row), `generating`, `ready`, `error`. The pages poll every 3 s while `generating`. The only trigger is the **Rebuild button** (labelled "Rebuild" on both pages); new messages or summaries do not invalidate or rebuild a graph.

### 7.3 Timeline graph

**Inputs:** all `summaries` rows (oldest first), all `pending_actions`, all `summary_action_links` for the seller.

**Nodes**
- *Bullet nodes* (`b:<key>`): one per summary bullet, shown **once, on the date it first appeared**. Key is the bullet id, or `date:index:text[:20]` if it has none. Carry-forward re-emissions on later dates are dropped, so a date column only exists if the summarizer produced new bullets that day. Because later copies are skipped, **the node shows the bullet's original text, not its latest edited text**.
- *Action nodes* (`a:<id>`): one per DB action, with type, current description (which may have been overwritten by updates), status `open` or `resolved`, reference, material, `since`, `resolved_at` and reason.

**Edges** come **only** from `summary_action_links`: relation `created` becomes `raises`, anything else becomes `resolves` (with the link's reason). No similarity or date inference is applied. A link is dropped if its bullet key is not among the shown bullets or its action is missing. Bullets that raise a still-open action get `has_open_action` and an entry in `open_actions_by_bullet` (drives the warning chip).

**Output shape:** `{columns: [{date, bullets[]}], actions[], edges[], open_actions_by_bullet, meta: {seller_id, seller_name, sources: {dates, summary_bullets, actions, raises_edges, resolves_edges, open_actions}}}`.

**Where its edges come from (the weak point).** `summary_action_links` is written **only by `backfill_summary_links.py`**, a manual CLI (`--seller <id>` or `--all`, `--dry-run`), confirmed by a repository-wide search for writers. For each summary that declared new or resolved actions it asks Gemini 2.5 Flash (through the shared client, `temperature=0`) to map each action id to the single best bullet id in that summary, with a 0 to 1 confidence and, for resolutions, a reason, then upserts on `(seller_id, summary_date, bullet_id, action_id, relation)`. No live code path writes the table. Result: summaries generated after the last backfill have action nodes with **no edges and no warning chips**. **verify** by comparing `SELECT seller_id, COUNT(*) FROM summary_action_links GROUP BY seller_id;` with the number of summaries and actions per seller.

**Other implementation notes**
- The build also queries `action_history`, `processed_days` and the distinct dates of `wa_events`, then never uses them (a comment says they are kept for future use). The `wa_events` query is a full scan per build, filtered on `client_id`.
- A heuristic bullet matcher (`_find_bullet`, `_tokens`, stop-word list) is defined and never called.
- Link-to-bullet lookup scans every bullet for each link, O(links x bullets), as synchronous CPU work inside the async task; it blocks the event loop on large sellers.
- Confidence values are stored and ignored; every stored link is drawn.

### 7.4 Entity graph

**Input:** every `wa_events` row for the seller (filtered on `client_id`) with non-empty `message_text`, **oldest first**, one line each: `[YYYY-MM-DD HH:MM] sender: text[:400]`. Accumulation stops when the next line would exceed **120,000 characters**. Because it is oldest-first, **for a large chat the newest messages are the ones dropped**. `meta.source_lines` versus `meta.message_count` shows whether truncation happened. OCR text, attachment data, categories and summaries are not included.

**Extraction:** one inline prompt in `main.py` (not in the YAML files, not routed through the prompt resolver, not versioned). It asks for entities of seven kinds, merging aliases ("Ambuja Cement" and "Ambuja Cement Ltd" become one node), skipping one-off trivial mentions, under 120 nodes, lowercase-slug ids, and edges labelled with short verb phrases ("buys from", "located in").

**Call:** Gemini 2.5 Flash through the **shared process-wide client** from `document_extractor.get_client()` (Vertex or API key), JSON MIME type, temperature 0, `max_output_tokens` 32,768, thinking budget 0, wrapped in `asyncio.wait_for(..., 240)`. It does **not** pass through the OCR limiter in `document_extractor.py` (§5.6), so a graph build and OCR draw on the same Gemini quota with no coordination.

**Parsing and validation:** strip code fences, regex out the outer `{...}`, `json.loads`, `json_repair` fallback. The only checks are that `nodes` is a list (`edges` defaults to `[]`). Nothing enforces unique ids, valid `kind` values, that edge endpoints exist, or the 120-node cap, since those are only requested in the prompt. The browser tolerates bad data: edges with unknown endpoints are skipped in the physics step and unknown kinds get a grey fallback colour.

**Entity resolution is entirely the LLM's job, inside one prompt.** Ids are model-generated slugs, so two rebuilds of the same seller can yield different ids, labels and edges. There is no diff or merge with the previous version, and the same real-world organisation appears as separate, unrelated nodes in each seller's graph.

**Provenance:** none. Nodes and edges carry no message ids, so a user cannot click through from an edge to the messages that support it.

### 7.5 Serving and access control

Browser, then Next.js `/api/graph` or `/api/graph2`, then agent `/api/graph{,2}/status`, then MySQL. The Next.js routes require a session and, for non-admins, that the channel's `owner_user_id` matches the user; the agent endpoints behind them are unauthenticated (§11). Each read returns the **entire** graph JSON (up to the 16 MB `mediumtext` limit) with no pagination or partial fetch.

### 7.6 Rendering

- **Entity graph page:** a hand-written HTML canvas renderer; no graph library is in `package.json`. A force simulation runs on every animation frame while mounted: pairwise repulsion (O(n^2), about 7k pairs at 120 nodes), spring attraction along edges, damping and weak centre gravity, starting from a randomised circle. Supports pan, zoom, node dragging, per-kind filter chips with a colour legend, and a detail panel listing a node's incoming and outgoing edges.
- **Timeline page:** custom layout with one column per date. Canvas width is `max(1400, dates x 180)` px and height follows the busiest day. Selecting a bullet or action opens its details; edges can be hovered.

### 7.7 Gaps against a real knowledge graph

| Gap | Effect today |
|---|---|
| Not a queryable store; whole-document JSON | No "which sellers does this org appear in?", no traversal, no use by other features |
| No cross-seller identity | The same company is a different node in every seller's graph |
| No provenance or temporal validity | Cannot verify an edge or say when a relationship was true |
| Full rebuild only, manual trigger | Graphs go stale silently; every rebuild is a fresh, possibly different, LLM result |
| Timeline edges depend on a manual backfill | Recent actions appear unlinked |
| Oldest-first truncation, single call | Large or long-running chats lose recent context |
| Stale `generating` state | If the agent restarts mid-build, the row stays `generating` and the page polls forever until someone clicks Rebuild (the in-memory guard is gone, so a retry works). The lifespan hook does not reset graph rows. |
| No quality evaluation | No way to measure entity merge or relation accuracy |

### 7.8 Proposed evolution *(proposal)*

None of these is implemented on this branch (there are no `kg_entity`, `kg_edge` or `kg_evidence` tables).

1. **Fix the timeline first.** Have the summarizer return the bullet-to-action mapping in the same JSON patch it already produces (tag each new and resolved action with its `bullet_id`), and write `summary_action_links` inside `_apply_and_save_summary`. This removes the manual backfill and its extra Gemini call.
2. **Normalise storage in MySQL** rather than adopting a graph database (about 100k events at the last measurement): `kg_entity(id, owner_user_id, kind, canonical_name, aliases)`, `kg_edge(src, dst, predicate, first_seen, last_seen, support_count)`, `kg_evidence(edge_id, event_id)`. Recursive CTEs cover neighbour and path queries. Revisit a graph store only at millions of edges.
3. **Anchor on structured data already extracted.** Shipment ids, vehicle numbers, GSTINs, invoice and e-way bill numbers (`wa_event_documents`), channels and actors (`users`, `group_members`), linked businesses (`parties`, `channel_parties`) and materials give high-precision, cross-conversation nodes with no LLM. Use the LLM only for soft entities and relations.
4. **Chunked, incremental extraction.** Extract per day or week with source message ids, merge by normalised name plus alias table, and update on ingest with debounce instead of one 120k-character call. This also fixes the truncation problem.
5. **Governance.** Scope graphs to the owner, route the prompt through the resolver and record prompt version and model in `meta`, validate output against a schema, and give builds a job id and heartbeat so stale `generating` rows recover.
6. **Expose it.** `GET /api/kg/entity/{id}` and `/neighbors` for the UI, and as retrieval context for the summarizer ("what else is open for this vehicle or buyer?"), which is the first point where the graph would affect pipeline output.

---

## 8. Data Architecture

### 8.1 Entity-relationship (logical)

`sellers` no longer exists as a table. `channels` replaced it, and `channels.id` equals the old `sellers.id`, so every `seller_id` column now logically points at `channels`. The database has no foreign keys from `wa_events` or `group_members` to `channels` (the app user lacks `REFERENCES`), so those edges are application-level.

```mermaid
erDiagram
  auth_users ||--o{ entity_types : owns
  auth_users ||--o{ channels : owns
  entity_types ||--o{ channels : classifies
  channels ||--o{ wa_events : "has (seller_id)"
  channels ||--o{ group_members : has
  users ||--o{ group_members : "member of"
  users ||--o{ wa_events : "actor"
  wa_events ||--o{ wa_event_documents : attaches
  transactions ||--o{ wa_event_documents : "cluster (transaction_id)"
  channels ||--o{ transactions : groups
  channels ||--o{ channel_parties : links
  parties ||--o{ channel_parties : linked_by
  transactions }o..o| marketplace_shipments : "suggested_shipment_id"
  channels ||--o{ marketplace_shipments : "seller_id / buyer_id (resolved)"
  channels ||--o{ summaries : "per day"
  channels ||--o{ pending_actions : tracks
  pending_actions ||--o{ action_history : audit
  summaries ||--o{ summary_action_links : cites
  pending_actions ||--o{ summary_action_links : cited_by
  channels ||--o{ processed_days : watermark
  channels ||--o{ processing_jobs : runs
  channels ||--o| seller_graphs : "timeline graph"
  channels ||--o| seller_entity_graphs : "entity graph"
  auth_users ||--o{ user_prompts : overrides
  prompt_templates ||--o{ user_prompts : base
  auth_users ||--o{ user_gmail_tokens : connects
```

`agent/migrations/000_schema.sql` defines 25 tables. Not drawn: `shipment_summaries` (keyed by `shipment_id`, not channel), `bot_instances`, and `prompt_test_runs` (no code reads or writes it, §13.2). `shipment_summaries` and the `wa_events.metadata->'$.shipment_ids'` join key (queried through `JSON_TABLE`) are one cross-conversation aggregate. The suggestion columns on `transactions` plus `marketplace_shipments` are a second one: a document cluster linked to a marketplace shipment by fuzzy score instead of by regex.

### 8.2 Key design decisions
| Decision | Rationale | Consequence |
|---|---|---|
| One `wa_events` table for WhatsApp **and** email | Same classifier, OCR and summary downstream; one UI model | Column names are WhatsApp-shaped (`group_id` = Gmail thread); `documents` was a `longtext` plus a child table, and is now always NULL |
| `channels` as the conversation registry (replaces `sellers`) | One row per WhatsApp group, Gmail thread or dump upload, with a generated `channel_type` | Old `seller_id` columns kept their values; no DB-level cascade, so delete routes clear dependants explicitly |
| `parties` and `channel_parties` | Tie a conversation to a marketplace business so documents and shipments can be matched | Needs a manual CLI sync and per-environment `source`; no foreign keys |
| `entity_types` per user, not global | Teams customise taxonomy and prompts | No shared catalogue; slug collisions are per-user |
| Derived data is regenerable | Summaries and actions can be rebuilt from `wa_events` | Re-runs cost LLM money; `reprocess` reuses stored classification to limit it |
| Shipment ID via regex gate, not LLM (email) | LLMs hallucinate IDs | Misses IDs in non-standard formats |
| Document shipment ids not trusted; fuzzy match instead | The extractor read sales-order numbers as `sh_id` | Suggestions are scored guesses that a person confirms |
| `metadata` JSON for variable fields | Taxonomies differ per vertical | Needs generated columns and indexes if filtering grows |

### 8.3 Sizing reference
`docs/schema.sql` (a dump from before the channels migration) has `wa_events` `AUTO_INCREMENT=101587`, about 101.6k events. The 81 MB SQL dumps of the baseline are no longer in the repo. `agent/migrations/000_schema.sql` is generated without data and has no counters. Current scale is small; every scaling concern in §14 is forward-looking. **verify** current volumes with `SELECT COUNT(*) FROM wa_events;`.

### 8.4 Channels, parties and marketplace tables

**Which schema file is authoritative.** `agent/migrations/000_schema.sql` (437 lines) is the up-to-date schema. Its header reads: full schema for a new database, equal to all migrations up to 010 applied (011 is for the marketplace database), generated from the stage database on 2026-10-28, no data. `migrate_db.sh` applies it and then `000_seed.sql` to a new, empty database. `docs/schema.sql` (435 lines) and the untracked, git-ignored copy `schema.sql` at the repo root are **stale**: they still hold a `sellers` table and `fk_wa_events_seller` and `fk_gm_seller` foreign keys, and have none of the new tables or columns. Do not use them for the ER model.

**New tables** (5 versus the old dump; the compatibility view `sellers` from migration 008 is not in `000_schema.sql`, nothing reads it, and a later commit removed it because the app database user cannot create views):

| Table | One row = | Key columns |
|---|---|---|
| `channels` | One WhatsApp group, Gmail thread or chat-dump upload. Replaces `sellers`. | `id`, `name`, `channel_type` (generated enum: `whatsapp_group` if `external_ref` ends in `@g.us`, `email_thread` for other values, `dump` when NULL), `external_ref` (old `sellers.chat_id`), `entity_type_id`, `owner_user_id`, `status` (`live`, `recent`, `dump`; old `sellers.source`), `input_dir`, `created_at`, deprecated `seller_id` and `seller_name`, `marketplace_seller_id` (unique) |
| `parties` | One external business synced from the stakeholders database | `source` (`stakeholders` or `stakeholders_stage`), `party_type` (`seller` or `buyer`), `party_id`, `business_name`, `business_vertical`, `business_category`, `vendor_or_customer_type`, `global_party_id`, `status`, `mobile`, `email`, `is_test`, `synced_at`. Unique on `(source, party_type, party_id)` |
| `channel_parties` | A link between a channel and a party | PK `(channel_id, party_ref)`, `role`, `match_method` (`manual`, `relink_open_marketplace`, `marketplace_fallback`, `id+name`), `confidence`, `linked_by`, `linked_at` |
| `marketplace_shipments` | One shipment pushed by the marketplace | PK `shipment_id`, `seller_id_mp`, `seller_id` (resolved channel), `seller_name`, `buyer_id_mp`, `buyer_id`, `buyer_name`, `vehicle_number`, `material`, `material_norm`, `quantity_kg` (always kg, tonnes times 1000), `status`, `raw_payload` JSON, `received_at` (IST), `updated_at` |

**Changed tables.** `wa_events` and `group_members` lost their foreign keys to `sellers`. `transactions` gained `anchor_ts` (UTC time of the first document, the linker's time key), `suggested_shipment_id`, `suggestion_confidence`, `suggestion_signals` (JSON), `suggested_at`, plus indexes `idx_txn_seller_anchor` and `idx_txn_suggested`. `wa_event_documents` gained `file_size`, `marketplace_file_url`, `transaction_id`, `pushed_at`, plus indexes `idx_wed_txn` and `idx_wed_unlinked`. The `transactions.documents` JSON column is no longer written; documents are hydrated from `wa_event_documents` by `transaction_id`. `wa_event_documents.pushed_at` has no writer anywhere in the repo.

**Migrations 004 to 011** (`agent/migrations/`):

| File | Effect |
|---|---|
| `004_marketplace_shipments.sql` | Creates `marketplace_shipments` |
| `005_sellers_marketplace_id.sql` | Adds `sellers.marketplace_seller_id` and a unique key (later carried to `channels`) |
| `006_channels_parties.sql` | Creates `channels`, `parties`, `channel_parties`; `channels.id` copies `sellers.id`; no foreign keys |
| `007_parties_vertical.sql` | Adds `business_vertical`, `business_category`, `vendor_or_customer_type` to `parties` plus an index; used by the Connect page filters |
| `008_sellers_to_channels.sql` | Cutover: converts `channels`, makes `id` auto-increment, makes `channel_type` a generated column, drops the two foreign keys, renames `sellers` to `sellers_legacy`, copies rows into `channels`, creates a `sellers` view. Rollback steps are in the header. |
| `009_shipment_suggestions.sql` | Suggestion columns on `transactions` and an index on `marketplace_shipments` |
| `010_marketplace_file_url.sql` | `wa_event_documents.marketplace_file_url` |
| `011_mp_recommended_shipment_json.sql` | **Marketplace database only:** converts `recommended_shipment_id` to a JSON list (existing scalars wrapped with `JSON_ARRAY`) |

The files `agent/migrations/001` to `003` of the baseline and the SQL dumps were deleted. There is no migration tracker: numbered files are applied by hand, and `*.sql` is git-ignored, so new files must be added with `git add -f` (per the DevOps doc).

**Columns that exist in no migration file.** `transactions.anchor_ts`, `wa_event_documents.transaction_id`, `wa_event_documents.file_size` and `wa_event_documents.pushed_at` appear only in `000_schema.sql` (generated from the stage database). Migrations 004 to 011 do not add them, so a database built from the old dump plus 004 to 011 would lack them. **verify** on each deployed database: `SHOW COLUMNS FROM transactions LIKE 'anchor_ts';` and `SHOW COLUMNS FROM wa_event_documents;`.

**Data population.** `parties` is filled by `migrate_channels_parties.py` (§6.8). `channels` rows come from the live ingest auto-create, the Gmail ingest, the `sellers/` seeding at startup and the UI.

**Other databases the agent reads or writes.** Marketplace: `mp_shipment_ocr_documents` (read and write), `mp_shipment`, `mp_sales_order`, `mp_sales_order_items`, `item`, `mp_recycler_details` (read). Stakeholders: `vendor_details`, `customer_details`, `customer_address` (read). The marketplace DDL is not in this repo.

**Time zones.** The agent pool and the UI session set `time_zone = '+05:30'`. `wa_events.created_at`, `processing_jobs` timestamps, `processed_days.processed_at` and `transactions.suggested_at` hold UTC, while some column defaults (`wa_events.updated_at`, `transactions` defaults) follow the IST session. See risk 28 in §15.

---

## 9. AI Design

| Stage | Model | Input | Output | Controls |
|---|---|---|---|---|
| OCR and extract | Gemini 2.5 Flash, `temperature=0` (Vertex when `VERTEX_CREDENTIALS` is set, else API key) | PDF (PyMuPDF-rendered, page 1), image, spreadsheet to text (8,000 chars) | `{document_type, fields{}, line_items[], summary, ocr_content}` | 21 document types plus `other` and `unreadable` (snake_case enum: `truck_photo_front`, `truck_photo_back`, `weighbridge_empty`, `weighbridge_full`, `eway_bill`, `lr_copy`, `sales_invoice`, `seller_invoice`, `back_purchase_invoice`, `aggregator_invoice`, `debit_note`, `credit_note`, `gst_document`, `auction_catalogue`, `qc_report`, `pod`, `goods_delivery_note`, `gate_entry_pass`, `purchase_order`, `payment_advice`, `payment_receipt`). Rules: dd/mm/yyyy, GSTIN OCR-fix, pincode check, weights in kg, money in INR, SH id from labels or the file name, invoice type from whether Acme Corp or Zenith is seller or buyer, `line_items` (the first item fills the top-level material, HSN, quantity and rate), and **empty versus full weighbridge** decided by what is filled in (a single weighment with NETT blank is `weighbridge_empty`, with the weight in `tare_weight_kg`, unless a LOADED or WITH MATERIAL marker or an implausible weight says otherwise; never put tare or gross into the quantity fields). Rate limit and daily-quota breaker; `OCR_CONCURRENCY` (ineffective). The baseline listed 14 Title-Case types. |
| Classify | Groq `openai/gpt-oss-120b`, temp 0, JSON mode, `max_tokens` 1024 | message + context (always empty) + OCR fields | `category`, `sub_category`, extracted data | Allow-list (unknown becomes `OTHER`), sub-category promotion, `CLASSIFY_CONCURRENCY`; prompt chosen by `entity_type` slug (admin) or the seeded template (non-admin, §6.6). Early returns without a call for empty text and for image-only messages with no OCR. |
| Summarize | Groq (same model), temp 0, `max_tokens` 4096 | **Delta input:** the new batch (1 or 3 messages), a tail of 3 earlier messages, up to 30 bullets of the previous day (read-only), the last 30 of today's bullets, open actions updated in the last 10 days, resolved-today | Bullets plus action patches | **Dedup and carry-forward done in Python, not trusted to the LLM**; optional `scope_shipment_id` |
| Entity graph | Gemini 2.5 Flash (not Groq), shared client | Raw messages, <=120k chars | `{nodes, edges}` in `seller_entity_graphs` | Single call, 240 s timeout; see §7 |
| Timeline graph | None | DB rows | `seller_graphs` | Deterministic; see §7 |
| Action-link backfill | Gemini 2.5 Flash, `temperature=0`, `max_output_tokens` 8192 | One summary's bullets and actions | Rows in `summary_action_links` | Manual script `backfill_summary_links.py` |
| Document linking | **None** | Extracted invoice, vehicle, e-way bill, SH id, material | `transactions`, `transaction_id` | Rules, 72 h window (§6.8) |
| Shipment suggestion | **None** | Cluster text, plates, quantities; shipments pushed by the marketplace | Suggestion columns, marketplace `recommended_shipment_id` | Weights 0.60 / 0.20 / 0.15 / 0.05, minimum score 0.15, similarity floor 0.80 (§6.8) |
| Sales-order suggestion | **None** | Cluster text and open sales orders | Marketplace `recommended_sales_order_id` | Weights 0.40 / 0.25 / 0.20 / 0.15, minimum score 0.40 (§6.8) |

**Prompt resolution:** `group > entity-type > user-default > built-in template` (versioned; raw or `{{var}}` override). Admin and legacy flows skip user lookup. The resolver picks the highest `user_prompts.version`, and the version is not recorded on results. `prompt_test_runs` exists in the schema but no code reads or writes it; the editor's preview route renders text without any database write.

**Taxonomies (selected by `entity_type` slug):** marketplace seller, buyer and transporter (12), internal (11), product (9), email (its own list of 16 entries in code including `OTHER`; the baseline counted 15). `epr-vendor-po` and `default` reuse the seller prompt. The **travel** taxonomy (2 ride categories, prompt file, UI panels) was removed. **verify** whether the counts 12, 11 and 9 include `OTHER` by counting the `CATEGORIES` list in `agent/whatsapp_agent/classifier.py`.

---

## 10. API Surface

**Agent (:8000)**
- *Ingest:* `POST /ingest`.
- *Read:* `GET /api/{messages,summary,shipment-summary,documents,actions,actions/{id}/history,transactions,email-events}`, `GET /api/sellers/{id}/preview-members`, `GET /api/fetch-emails/status`.
- *Write:* `POST/PATCH /api/actions`, `PATCH /api/actions/{id}/resolve`, `POST/PATCH/DELETE /api/transactions`.
  - `POST /api/transactions` is now a non-destructive catch-up and ignores `force`.
  - `PATCH /api/transactions` takes a `doc_id` and re-scores both clusters.
  - `DELETE` only clears the in-memory running flag.
- *Jobs:* `POST /api/run/start`, `GET /api/run/status`, `DELETE /api/run/stop`, `GET/POST/DELETE /api/replay/*` (`days`, `status`, `day`, `data`), `POST /api/reclassify`, `POST /api/summary/generate-for-shipment`, `POST /api/graph{,2}/generate` and `GET /api/graph{,2}/status`.
- *Attachments:* `GET /api/attachments/file`, `POST /api/attachments/{update-s3,backfill-s3}`.
- *Email:* `POST /api/gmail/{pubsub,watch}`, `POST /api/{fetch-emails,source-sync}`.
- ***Marketplace (new):*** `POST /api/marketplace/shipment`. Body: `shipment_id`, `seller_name`, `buyer_name`, `material` (all required), `quantity_kg` or `quantity_mt` (one required, tonnes times 1000), optional `seller_id` or `seller_id_mp`, `buyer_id` or `buyer_id_mp`, `vehicle_number`, `status` (default `active`). Returns 400 on missing fields and `{status, shipment_id, matched_seller_id, quantity_kg}` on success. **No authentication** (the handler says so).
- *Ops:* `GET /health` (returns `{status, timestamp}` only; no database or model check).

Compared with the baseline, exactly one agent route was added and none removed. The CORS middleware is unchanged. The legacy `email_agent/server.py` still declares `/api/documents` and `/api/replay/day` but is not started by any script.

**Bot (:3001)**: `GET /status`, `GET /groups`, `POST /config`, `POST /media/backfill`; tenant: `POST /mt/start`, `GET /mt/{status,groups}`, `POST /mt/{disconnect,logout}?user=<uuid>`. Unchanged. `/media/backfill` now reads its S3 settings from environment variables.

**UI**: page routes under `/email/*`, `/whatsapp/*`, `/settings/prompts`; 111 route handlers (45 root `api`, 32 `whatsapp/api`, 34 `email/api`), roughly half proxying to the agent (replay, run, documents, summary, transactions, graphs) and half querying MySQL directly (actions, channels, members, cache-groups, entity-types, bot/*). New handlers:
- `POST /api/marketplace/shipment`: public passthrough to the agent's route of the same path. It forwards the raw body to `${AGENT_URL}/api/marketplace/shipment`, returns the agent's status and body, and answers 502 when the agent is unreachable. No session is required (`/api/marketplace` is in the proxy's public paths).
- `GET /whatsapp/api/parties`: session required. Searches `parties` by name, id or mobile (`q`, `vertical`, `type`). The source is `stakeholders` when `APP_ENV=prod`, else `stakeholders_stage`; default vertical `Open Marketplace`; 20 rows, completed first.
- `GET|POST|DELETE /whatsapp/api/channels/[id]/parties`: session required. Lists, links and unlinks businesses for a channel. POST takes `{party_ref, replace?}` and stores `match_method='manual'` and `linked_by`.

Changed handler behaviour (same endpoints): `bot/start` and `bot/stop` empty `auth_store/` instead of removing it, and `sellers`, `cache-groups`, `members`, `export` now read `channels` and parties.

---

## 11. Multi-Tenancy & Security Model

- **Identity:** `auth_users` (bcrypt hash and/or Google OAuth `google_sub`). Login sets cookie `wa_auth` to the user UUID, `httpOnly`, `sameSite=lax`, 7 days, with no `secure` flag, no signature and no server-side session store. The shared-password fallback login now issues the synthetic admin UUID `00000000-0000-0000-0000-000000000001`. The legacy value `"1"` is **still accepted as admin** by `ui/proxy.ts` and `ui/lib/session.ts`, so any client can send `wa_auth=1` and act as admin. The proxy only checks the cookie's shape (any UUID passes); real checks are in route handlers through `getSessionUser`. A handler that does not call it is open to any UUID-shaped cookie.
- **Isolation:** logical only. `owner_user_id` on `channels` and `entity_types`; UI queries scope by owner for non-admins; bot sessions isolated by auth directory per user. Admin bot start and stop **empties all of `auth_store/`**, including tenant sessions.
- **Authz boundary:** enforced **in the UI layer**. The agent (:8000) and bot (:3001) have **no authentication**, the agent has `CORS allow_origins=["*"]`, and the bot sets `Access-Control-Allow-Origin: *`. The agent binds `0.0.0.0` in both start modes and the bot control server binds all interfaces. Anyone who can reach those ports can read and write any tenant.
- **Deliberately public endpoints:** `POST /api/marketplace/shipment` (agent and UI), and `/api/gmail/pubsub` (UI proxy public path; no Pub/Sub JWT or audience check in the handler). The DevOps doc says port 8000 is published as `api.example.com` and 3001 stays internal. **verify** whether the ingress restricts the public agent hostname to those two paths. If it does not, every unauthenticated agent endpoint is reachable from the internet. The check needs the ingress or WAF configuration, which is not in the repo.
- **Default credentials:** the agent seeds the admin from `AUTH_USERNAME` and `AUTH_PASSWORD` when `auth_users` is empty, defaulting to `admin` and `changeme123`. The UI has its own fallback login with the same defaults (three auth routes), which works whenever the supplied username and password equal those variables, even when `auth_users` is populated. `.env_*.example` marks `AUTH_PASSWORD` as required.
- **Secrets:** see §15, item 1. No secret patterns are present in tracked files at HEAD, and secret files on disk are git-ignored.
- **PII:** chats include names, phone numbers, GSTINs, invoices. These are sent to Groq and Gemini third-party APIs. The audit hook sends full message text to an external compliance API when `AUDIT_API_URL` is set. Documents and their OCR fields also go to the marketplace database and a second S3 bucket. Logs and disk caches hold PII (§13.7).

---

## 12. Deployment & Operations (as found on `sanket_dev`)

### 12.1 Deployment layout

```mermaid
flowchart TB
  subgraph VM[VM mode: three scripts under a supervisor]
    SA[start_agent.sh<br/>uvicorn main:app<br/>reload only if DEV=1]
    SB[start_bot.sh<br/>node src/index.js]
    SU[start_ui.sh<br/>next start :3000]
  end
  subgraph DK[Docker mode: one image, one container]
    EP[docker-entrypoint.sh<br/>needs docker/render-config.mjs<br/>and docker/config.template.yaml]
    EP --> A2[agent :8000]
    EP --> B2[bot loop, restart after 3 s]
    EP --> U2[UI :3000]
  end
  subgraph Disk[Shared local disk or volumes]
    AS[auth_store/]
    MS[media_store/]
    MC[message_cache/]
    SL[sellers/]
    CF[config/default_APP_ENV.yaml]
  end
  CFG[config_APP_ENV.yaml and .env_APP_ENV] --> SA
  CFG --> SB
  CFG --> SU
  CFG --> EP
  SA --- Disk
  SB --- Disk
  SU --- Disk
  A2 --- Disk
  B2 --- Disk
  U2 --- Disk
  SA --> EXT[(MySQL, S3, Groq, Gemini,<br/>Pub/Sub, marketplace DB and bucket)]
  A2 --> EXT
  MIG[migrate_db.sh<br/>000_schema.sql + 000_seed.sql] --> EXT
```

### 12.2 Containers (new)

- `Dockerfile` builds **all three processes into one image**. Stage 1 uses `node:22-bookworm-slim` for the bot dependencies and the UI build. The final stage is `python:3.12-slim-bookworm`. It installs `psmisc` (for `fuser`), copies only the `node` binary (no npm) and replaces `/usr/local/bin/npm` with a shim that exits 0. As a result the legacy UI route `ui/app/api/bot/start/route.ts`, which runs `npm run dev:once`, does nothing except empty `auth_store/`. It runs as user `app` (uid 1000), sets `APP_ENV=stage` by default and `PYTHONUNBUFFERED=1`, exposes 3000 and 8000, and creates `auth_store`, `media_store`, `message_cache`, `sellers` and `logs`. It seeds `config/` into `/opt/seed/config`. `HEALTHCHECK` runs every 30 s (start period 60 s, 3 retries) against `http://127.0.0.1:8000/health` and `http://127.0.0.1:3000/login`. **The bot on :3001 is not checked.**
- `Dockerfile.ui` builds the UI only: `node:22`, `APP_ENV=prod` default, `NEXT_PUBLIC_API_URL` build argument, `HEALTHCHECK` on `/login`, `next start --port 3000`. It implies separate containers for bot and agent that share a network namespace and volumes.
- `docker/docker-entrypoint.sh` (`set -euo pipefail`) runs the agent (`python -m uvicorn main:app --host 0.0.0.0 --port ${AGENT_PORT:-8000}`, no `--reload`, one worker), the bot in a `while true; node src/index.js; sleep 3` loop, and the UI (`next start --port ${UI_PORT:-3000}`). It uses `wait -n`, so if the agent or the UI exits, the container exits and a restart policy is expected to bring it back. It copies Gmail `credentials.json` and `token.json` from `/run/secrets/gmail` into `agent/email_agent/` if they are missing (copied, not bind-mounted, because the agent rewrites `token.json`), and seeds the `config/` volume from `/opt/seed/config` (copying only missing files).
- **Broken as committed (static check).** Line 12 of the entrypoint runs `node docker/render-config.mjs` under `set -e`. Its comment says `config_<APP_ENV>.yaml` is generated from `docker/config.template.yaml` and `.env.default`. The `docker/` directory contains only `docker-entrypoint.sh` and `.gitkeep`, and git history for those two files is empty. The container therefore exits at start unless both files are supplied from outside this branch. The commit that added the Docker files says they are DevOps's container build with `.env.prod` not included. **verify** with DevOps whether the two files live elsewhere. The entrypoint's design (render the config from a template plus environment) also differs from `docs/DEVOPS_DEPLOYMENT.md`, which says to mount `config_prod.yaml` as a file.
- **Build inputs missing.** `Dockerfile` copies `gcp-service-account.json` into the image (a Vertex service-account file). It is not in the repo, and no `.gitignore` rule matches it, so it could be committed by accident. The build fails without it.
- **No `.dockerignore` and no `docker-compose.yml`** are in the repo. The DevOps doc says a `.dockerignore` must exist (excluding `node_modules`, `ui/.next`, `agent/venv*`, runtime directories, `config_*.yaml`, `.env*`, the Gmail JSON files). Without it, `COPY agent agent` and `COPY ui/ ./` pull in a local `agent/venv`, `agent/service-account.json`, `ui/node_modules` and `ui/.next` when present (they are present in this checkout). The compose sketch in the DevOps doc is labelled untested, and it uses `venv/bin/python` while the `Dockerfile` installs dependencies system-wide.

### 12.3 VM scripts (new)

- `start_agent.sh`: sets `APP_ENV` (default `stage`), refuses to start if `config_$APP_ENV.yaml` is missing, picks Python from `$PYTHON`, `agent/venv`, `agent/venv_email`, else `python3`, checks the port is free, and runs `exec python -m uvicorn main:app --host 0.0.0.0 --port "$PORT" $RELOAD`. **`--reload` is opt-in:** the variable is `DEV`, and only `DEV=1` adds the flag. There is still no `--workers`.
- `start_bot.sh`: requires `.env_$APP_ENV`, runs `npm ci` if Baileys is missing, creates `auth_store media_store logs`, then `exec node src/index.js`.
- `start_ui.sh`: requires `config_$APP_ENV.yaml` and `.env_$APP_ENV`, runs `npm ci` if needed, builds when `.next/BUILD_ID` is absent or `BUILD=1`, then `exec next start --port ${UI_PORT:-3000}`.
- `setup.sh`: creates `agent/venv` (Python 3.12), installs `agent/requirements.txt`, runs `npm ci` for bot and UI, copies the `*.example` config and env files if missing.
- `migrate_db.sh`: reads `MYSQL_*` from `config_<env>.yaml`, creates the database, refuses a non-empty one, loads `agent/migrations/000_schema.sql` then `000_seed.sql`. Migrations 004 to 011 are applied by hand.
- All scripts `exec` the real process, so a supervisor (systemd, PM2 or supervisord per `docs/DEPLOY.md`) owns restarts.

### 12.4 Environment and configuration selection (new)

`APP_ENV` (`stage` or `prod`, default `stage`) selects every per-environment file:

| File | Read by |
|---|---|
| `config_<APP_ENV>.yaml` (git-ignored; templates `config_stage.example.yaml`, `config_prod.example.yaml`) | agent (`agent/config.py`), UI (`ui/lib/db.ts`, `ui/lib/google-auth.ts`), `start_*.sh` checks |
| `.env_<APP_ENV>` (git-ignored; templates `.env_stage.example`, `.env_prod.example`) | bot (`src/env.js`), agent (`main.py`), UI (`ui/next.config.mjs`) |
| `config/default_<APP_ENV>.yaml` (tracked; `config/default.yaml` is gone) | bot, and written by the bot's `POST /config` and the UI `/api/sellers` route |

The single repo-root `config.yml` is no longer read by any code. The two env templates differ only in `S3_PREFIX` (`Marketplace/production` versus `Marketplace/stage`). New config keys: `VERTEX_CREDENTIALS`, `VERTEX_PROJECT`, `VERTEX_LOCATION`, `MARKETPLACE_ENV`, `MARKETPLACE_DB_*`, `MARKETPLACE_S3_*`, `STAKEHOLDERS_SSH_*`, `STAKEHOLDERS_DB_*`, `STAKEHOLDERS_STAGE_DB_*`, `APP_ORIGIN`, `GOOGLE_OAUTH_*`. Bot environment variables include `AGENT_URL`, `S3_*`, `LOG_LEVEL`, `SLACK_WEBHOOK_URL`, `GROQ_CLASSIFY_MODEL`, `AUTH_USERNAME`, `AUTH_PASSWORD`; other switches are `DEV`, `BUILD`, `PYTHON`, `AGENT_PORT`, `UI_PORT` and the UI build argument `NEXT_PUBLIC_API_URL`.

### 12.5 Operating facts

- **PM2 file is unusable.** `ecosystem.config.cjs` is unchanged: it points at `dist/index.js` (which does not exist), `instances: 1`, `max_memory_restart: '512M'`, logs to `./logs/err.log` and `./logs/out.log`. The DevOps doc says explicitly not to use it, and no script does.
- **Single instance of everything** is still required (exactly one replica, Recreate deploys, a graceful stop of about 10 s per the DevOps doc). The agent runs one uvicorn worker, so the in-memory state in §5.1 is coherent; adding workers breaks it.
- **Admin bot lifecycle is controlled from the UI process** (`child_process.spawn`, `pkill`, `fuser`). The start and stop routes no longer remove the `auth_store` directory; they delete every entry inside it, so a Docker volume mount survives. The effect on sessions is the same (new QR scan, tenant sessions wiped). `docs/DEPLOY.md` and the DevOps doc both warn not to use the UI "Start bot" in containers. The legacy route runs `npm run dev:once` and does not kill anything.
- **Bot, agent and UI share a filesystem.** Media is passed by `local_path` (`media_store/`, with a fallback to the basename), the UI spawns the bot and reads and writes `../auth_store`, `../config/default_<env>.yaml`, `../message_cache` and `../sellers`, and the agent reads `sellers/<name>/` chat dumps. Splitting hosts requires an S3-first media handoff and APIs for the other two.
- **Volumes (per the DevOps doc and the image):** `auth_store`, `media_store`, `message_cache`, `sellers`, `config`, and `logs` (created but unused in the Docker flow).
- **Health check.** `/health` is a liveness stub. In VM mode nothing restarts a hung agent. In Docker mode the `HEALTHCHECK` plus the exit-on-failure entrypoint gives container-level restart if a restart policy exists (**verify**).
- **Jobs are lost on restart.** Background work uses in-process `asyncio.create_task` and `BackgroundTasks`. `processing_jobs` records state, and only the `resume` flag on `/api/run/start` re-derives progress (from `wa_events`).
- **Log destinations** are in §13.4. There are no metrics, tracing, alerting or dead-letter store.
- **Media lifecycle:** per-file deletion, a bot-side delete on failure and a 5-day purge (§4.1, §13.5).
- **Resource figures from the DevOps doc (not measured here, **verify**):** agent about 250 MB, bot about 435 MB after 71 days, UI build about 0.8 GB peak; suggested limits agent 1 GB, bot 768 MB, UI 512 MB; current host 2 vCPU and 3.7 GB RAM, aarch64. The DevOps doc also lists open items: the production marketplace table is missing, Google OAuth redirect URIs are not registered, email ingestion is off, the S3 key is scoped to the stage prefix, old AWS key literals remain in git history, `npm audit` findings (bot 23 including 4 critical; UI 10 including 1 critical) and 13 ignored TypeScript errors.
- **Which deployment is real is not settled by the repo.** The DevOps doc says the production EC2 host still uses the older `config.yml`, `.env`, `ui/.env.local` layout with `nohup` and disabled systemd units. **verify** on the host.

---

## 13. Processing Records and Logs

This section answers one question: what records and logs of already-processed information exist today, and what is missing. It is as built on `sanket_dev`. `message_cache/` and `auth_store/` contents were not opened (the repo's `CLAUDE.md` forbids it), so statements about them come from code.

### 13.1 Overview and the short answer

**Yes, records of processed information exist, but they are uneven.**

- **Results are durable.** The database holds the processed output itself: `wa_events` (classification), `wa_event_documents` (OCR and storage fields), `summaries`, `pending_actions` and `transactions`. A few tables are audit-style: `action_history`, `processing_jobs`, `processed_days`, and the suggestion columns on `transactions`.
- **There is no processing log.** Nothing records, per message or per document, which model or prompt produced a result, how long it took, whether it failed, or how many attempts it needed. A classifier failure is stored as an ordinary `OTHER` row.
- **Operational logging is only `print()` (Python) and pino (Node) to stdout.** The application persists and rotates nothing. One Python line prints full message content (§13.7).
- **Reprocessing is only partly prevented.** Live ingest runs OCR and classification before it checks for a duplicate, so only the final database write is idempotent (§13.3).

Schema note: all table and column names below come from `agent/migrations/000_schema.sql`, not from the stale `docs/schema.sql` (§8.4).

### 13.2 Database records of processed work

| Record | One row = | Written by | Read by | Prevents reprocessing? | Main limit |
|---|---|---|---|---|---|
| `wa_events` | One ingested message (WhatsApp, email or dump) | `save_message` in `mysql_storage.py` (live, replay, full run, email) | Agent message and summary reads; UI | **Partly.** `UNIQUE(entity_id)` makes the write idempotent, but OCR and classify run before the write | No processing metadata beyond category and sub-category |
| `wa_event_documents` | One attachment of a message, with OCR fields, S3 keys and `transaction_id` | `save_message` (deleted and re-inserted per event on every write) | Summaries, transactions, marketplace sync, UI documents | **Only for OCR on a full-run resume** (extracted filenames are skipped) | `pushed_at` is never written; `local_path` can point to a deleted file |
| `processed_days` | One replayed day for one chat | `mark_day_processed` (replay and email replay) | `is_day_processed`, `/api/replay/days` | **Yes**, for the replay-day action only | Primary key is `(date_val, group_id)` with no seller id; live ingest never writes it |
| `processing_jobs` | One background job run (`replay`, `full`, `transactions`) | `create_job` and `update_job` | **UI SQL only** (status badges); the agent's own `get_latest_job` is never called | **No** (a log, not a queue) | Stale `running` rows; only status, error and `classified_messages` are ever updated |
| `action_history` | One event (`created`, `updated`, `resolved`) of one action | `_log_action_event` in `mysql_storage.py` | `GET /api/actions/{id}/history`; UI | n/a (audit trail) | `timestamp` is the business date, not wall-clock; hard deletes leave no trace |
| `pending_actions` | One open or resolved action item | `create_action`, `resolve_action`, `update_action` | Summaries, UI | **Yes.** `INSERT IGNORE` by id plus a fingerprint check | Hard deletes (`delete_actions_for_date`, `delete_actions_for_shipment`) |
| `summaries` | One (channel, day) summary; the JSON also holds the day's `new_actions`, `resolved_action_ids`, `updated_actions` | `save_summary` | Summary reads | **No** (rebuilt each batch, upsert) | Overwritten in place; no versions |
| `summary_action_links` | One bullet-to-action link with confidence and reason | **Only** `backfill_summary_links.py` (manual CLI) | Timeline graph | No | No live code path writes it |
| `shipment_summaries` | One (shipment, day) email summary | `save_shipment_summary` | Shipment summary endpoints | No | `generated_at` only |
| `seller_graphs`, `seller_entity_graphs` | Cached graph for a chat, with `status`, `error`, `generated_at` | Graph builders in `main.py` | `/api/graph/status`, `/api/graph2/status` | Yes (cached until rebuilt) | One row per chat, overwritten |
| `transactions` | One document cluster, with `message_ids`, timeline, grouping signals | `link_document.py` | `get_transactions`, UI, shipment matcher | **Yes.** Only documents with `transaction_id IS NULL` are linked | Not cleared by `clear_all_data` |
| `transactions.suggested_shipment_id`, `suggestion_confidence`, `suggestion_signals`, `suggested_at` | The current shipment (and, for seller groups, sales-order) suggestion for a cluster, with candidate scores | `shipment_matcher.py` | `marketplace_doc_sync.py`, the matcher, UI | Partly: each refresh re-scores; writes to the marketplace skip unchanged values | Only the latest decision is kept; `suggested_at` is UTC |
| `marketplace_shipments` | One shipment pushed by the marketplace, with `raw_payload` and `received_at` | `marketplace_shipments.py` (`POST /api/marketplace/shipment`) | Shipment matcher | Yes (PK `shipment_id`, upsert) | Endpoint is unauthenticated |
| `channel_parties` | A channel-to-business link with `match_method`, `confidence`, `linked_by`, `linked_at` | `migrate_channels_parties.py`, UI | Marketplace sync, matcher | n/a | The only provenance of party links |
| `prompt_test_runs` | A stored prompt test | **Nothing** | **Nothing** | n/a | **Dead table** |
| `bot_instances` | One WhatsApp bot instance record | `upsert_bot_instance` | Bot status | n/a | Connection state only |

**`wa_events` detail.** `category` and `sub_category` are the classifier output, `metadata` holds its `extracted_data`, and `created_at` is the original message time in UTC. `updated_at` is the replay date or processing time. `entity_id` is the WhatsApp or Gmail message id.

**`wa_event_documents` detail.** OCR fields: `doc_type`, `invoice_number`, `ewb_number`, `vehicle_number`, `material`, `quantity_kg`, `rate_per_kg`, `total_amount`, `sh_id`, `doc_date`, `raw_text` (OCR summary), `ocr_content` (full text). File fields: `local_path`, `file_size`, `s3_key`, `s3_url`, `marketplace_file_url`. `s3_key IS NULL` means no S3 copy. Because the local file is then deleted anyway (§13.5), such a document is unrecoverable, and `POST /api/attachments/backfill-s3`, which selects exactly those rows, can only count them as failed. The extractor returns `Unreadable` on rate limits and quota exhaustion, and that string is stored as `doc_type`, so a failed OCR and an unreadable document look the same.

**`processing_jobs` detail.** Columns: `id`, `seller_id`, `type`, `status`, `phase`, `total_messages`, `total_batches`, `completed_batches`, `classified_messages`, `ocr_total`, `ocr_done`, `error`, `current_batch_preview`, `started_at`, `completed_at`. Rows are created for `replay`, `full` and `transactions` jobs and by the email replay. The progress columns (`phase`, `total_*`, `completed_batches`, `ocr_*`, `current_batch_preview`) are allowed in `update_job` but no code path passes them; live progress lives only in memory dicts. Known defects:
1. A replay that returns early because the day is already processed has created its row but never updates it, so the row stays `running` and the UI shows the chat as running.
2. `DELETE /api/run/stop` cancels the task, and cancellation bypasses `except Exception`, so the row stays `running`.
3. Nothing reads job rows to resume work.
4. The UI shows only the latest job of any type per channel, including a `transactions` job.
5. Email replay errors are written without an error message.
6. `started_at` is written as a UTC string while the pool session is IST.
7. The UI's channel delete does not delete job rows, `action_history`, `summary_action_links` or graph rows.

**`processed_days` detail.** Written at the end of a successful `_run_replay` and of the email replay. Read by `is_day_processed` (skips unless `force` or `reprocess`) and `GET /api/replay/days`. Removed by `unmark_day_processed` (which also deletes that day's events, documents, summaries and actions), `clear_seller_data`, `clear_all_data` and the UI delete. Neither read function filters by seller. A day that fails midway is unmarked but its partial rows remain until the next non-skipped run wipes them.

**`action_history` and `pending_actions` detail.** `created` is written only if the `INSERT IGNORE` inserted, `resolved` only when an open action transitioned, `updated` only when description, material or reference changed. `pending_actions.resolved_by` is `llm` or `user`. Not logged in history: hard deletes, `unmark_day_processed`, `clear_*`.

**`summaries` detail.** One row per `(seller_id, window_date)`. It is a running record: each batch updates the same row. An LLM JSON parse failure sets `parsed = {}`, and the function still returns a result and bumps `generated_at`, so a batch can be absorbed with no bullets and no marker. An LLM exception is caught in `summarize_batch` and returns nothing, logging `[summarize_batch] ... LLM failed`.

**Shipment suggestion and marketplace sync status.** There is no `shipment_suggestions` table. The current suggestion is on `transactions`. `suggestion_signals` holds the first document time, plates, quantities, the top-10 candidates with per-signal scores, `result` (`no_candidates`, `no_match` or the chosen outcome), `chosen`, `shipment_ids`, and for seller groups `sales_order`. When a cluster leaves scope, the suggestion is withdrawn and `suggestion_signals` becomes `{"result": <status>}`. The marketplace sync is an upsert into the marketplace table keyed on `file_url`. **No local column records whether, when or with what result a document was synced.** `wa_event_documents.pushed_at` exists but nothing writes it. The only evidence is the log line `[marketplace-sync] doc=<id> inserted|updated`, or `failed`.

### 13.3 Reprocessing, idempotency and resume

**Live WhatsApp ingest.** `_ingest` never checks whether the `message_id` already exists before running OCR and the classifier. A redelivered message is OCR'd and classified again, and the LLM cost is paid again. `save_message` then upserts `wa_events` on `entity_id` and **deletes and re-inserts all `wa_event_documents` rows** for the event, which drops their `transaction_id` until `link_document` links them again. Only the database write is idempotent.

**Email ingest** deduplicates first: it selects existing `entity_id` values and skips them (the disabled poller did the same).

**Replay and full run** mint a new random `message_id` (`uuid.uuid4().hex`) for every message. `entity_id` therefore never collides, and replaying a chat dump creates duplicate rows unless the day was wiped first (`unmark_day_processed`) or, for a full run, `clear_all_data` ran first.

**Reclassify** overwrites `category` and `sub_category` in place and keeps no previous value.

| Mechanism | Key | Scope |
|---|---|---|
| DB idempotent save | `wa_events.entity_id` | Every writer (write only; compute is not skipped) |
| Email pre-dedup | `entity_id` in `wa_events` | Email only |
| Full-run resume | `(timestamp, sender)` of stored messages; extracted filenames for OCR | `POST /api/run/start {resume:true}`; a fresh run first calls `clear_all_data` |
| Replay day skip | `processed_days` | Per day, unless `force` or `reprocess` |
| Replay reprocess caches | Message text and attachment filename (from stored rows) | Reuses stored classification and OCR; the classifier cache is bypassed when the message has an OCR document type |
| Action dedup | Fingerprint plus `INSERT IGNORE` on id | Actions |
| Transaction link | `transaction_id IS NULL` | Documents (live linking and the catch-up job) |
| Gmail Pub/Sub history id | In-memory `_pubsub_last_history_id` | **Resets on restart** |

### 13.4 Log output per service

**Node bot (pino).** The logger is created in `src/core/logger.ts` (compiled `logger.js`) with the `pino-pretty` transport: `colorize: true`, `translateTime: 'SYS:yyyy-mm-dd HH:MM:ss'`, `ignore: 'pid,hostname'`. Output goes to **stdout** as pretty-printed text with ANSI colours, not JSON. The level comes from `app.logLevel` (`debug`, `info`, `warn`, `error`; default `info`), overridable by `LOG_LEVEL`; `config/default_stage.yaml` sets `debug` and `config/default_prod.yaml` sets `info`. Docker and the UI run `node src/index.js` (the committed compiled JS), not `dist/index.js`.

Representative lines (illustrative, assembled from the logger options and the call sites; child-logger fields print as indented key-value lines):

```text
[2026-12-02 10:15:03] INFO (wa-bot): Message parsed
    module: "ingestion"
    messageId: "<id>"
    chatName: "<group name>"
    from: "<sender display name>"
    needsStorage: true
    hasMedia: false
    isHistorical: false
[2026-12-02 10:15:04] WARN (wa-bot): Ingest returned error
    module: "ingestion"
    status: 500
[2026-12-02 10:15:09] INFO (wa-bot): ingest OK            (per-user sessions only)
    module: "mt-baileys"
    messageId: "<id>"
    ownerUserId: "<user uuid>"
```

| Line | Where |
|---|---|
| `messages.upsert received` (info, `chatIds`) | `baileys-client.js` |
| `Message parsed` (`messageId, chatName, from, needsStorage, hasMedia, isHistorical`) | `ingestion/index.js` |
| `Media downloaded` (`messageId, chatId, mimetype, size`), `Media download failed - ingesting without attachment` (warn) | `media-downloader.js`, `ingestion/index.js` |
| `Ingest returned error` (`status`), `Failed to POST to /ingest` | `ingestion/index.js` (**success is not logged on the admin path**) |
| `ingesting message`, `ingest OK` (`messageId, chatId, ownerUserId, hasMedia, attachedCount`), `ingest non-2xx` (`status`, body first 200 chars), `ingest fetch error`, `history batch` | `multi-tenant-bot.js` (`ingest OK` is the only per-message success line in the Node code) |
| `[unhandledRejection] <msg>` on stderr, `Fatal error: ...` | `src/index.js` |

**Python agent (`print` only).** No `logging` module is used anywhere in `agent/`. Everything is `print()`, with no levels, timestamps, request ids or structured format. Tags are in square brackets and some carry the chat (seller) id. `PYTHONUNBUFFERED=1` is set in the Dockerfile. uvicorn adds its own **access log** to stderr (library default, not configured in this repo): one line per request with the method, path and status, such as `INFO:     127.0.0.1:<port> - "POST /ingest HTTP/1.1" 200 OK`. It has the HTTP status but no message id.

| Event | Format (copied from code) | Module |
|---|---|---|
| DB pool | `[mysql] pool created -> {host}:{port}/{db}` | `mysql_storage.py` |
| Classifier result | `[classifier] -> {category} / {sub_category} (conf={confidence})` | `whatsapp_agent/classifier.py` |
| Classifier failure | `[classifier] ERROR: {e} \| raw={first 200 chars of the LLM reply}` | same |
| Prompt resolver fallback | `[classifier] resolver error, falling back: {e}` (same for `[summarizer]`, `[extractor]`) | classifier, summarizer, extractor |
| Extractor throttling | `[extractor] 429 rate limit, backing off {s}s (attempt {n}/6)`; `[extractor] Gemini daily quota exhausted - skipping all OCR until restart` | `document_extractor.py` |
| Summariser | Full prompt and full parsed JSON; `[summarizer] JSON parse error: {e} \| raw: {raw[:200]}` | `summarizer.py` |
| Summary failure, live | `[summarizer:{seller_id}] {e}` | `main.py` |
| Summary failure, batch | `[summarize_batch] seller={id} date={date} LLM failed: {e}` | `main.py` |
| Replay | `[replay:{seller}:{date}] summary error after batch ending at msg {n}: {e}`; `... rolling_result is None, falling back to full-day summary`; `[replay:{seller}:{date}] {e}` plus traceback | `main.py` |
| Full run | `[full-run:{seller}] cleared old data` / `parsing chat dump...` / `{n} messages, {b} batches` / `running OCR on {n} attachments in parallel...` / `OCR complete` / `done - {n} messages classified` / `resume: skipping {n} already-processed messages` | `main.py` |
| Reclassify | `[reclassify:{seller}] error on event {id}: {e}` | `main.py` |
| S3 | `[s3] upload attempt {n} failed for {local_path}: {e} - retrying`; `[s3] upload failed after 3 attempts for {local_path}: {e} - no S3 copy`; `[s3] marketplace copy failed for {key}: {e}`; `[s3] presign failed for {key}: {e}` | `main.py` |
| Media cleanup | `[media-cleanup] removed {n} files older than 5 days`; `[media-cleanup] failed: {e}` | `main.py` |
| Audit | `[audit:{seller}] HTTP {status}: {first 200 chars of response}`; `[audit:{seller}] {e}` | `main.py` |
| Linking | `[link_document] failed doc={id}: {e}` | `mysql_storage.py`, `main.py` |
| Marketplace sync | `[marketplace-sync] doc={id} inserted\|updated`; `... skipped: no s3_url`; `... failed: {e}` | `marketplace_doc_sync.py` |
| Matchers | `[shipment-matcher] doc={id} cluster={c} failed: {e}`; `[shipment-matcher] cluster={t} sales order suggestion failed: {e}`; `[so-matcher] drop addresses unavailable: {e}` | matcher modules |
| Email | `[fetch-emails] ...`, `[gmail-poll] checking {n} known threads for new replies`, `[email-s3] uploaded {filename} -> {s3_key}`, `[email-summary] summary failed for seller {id}: {e}` | `email_ingest.py` |
| Pub/Sub | `[pubsub] notification for {email} historyId={id}`; `[pubsub] {n} new/updated thread(s) - processing`; `[pubsub] no new threads in history - nothing to do`; `[pubsub] skipping draft message`; `[pubsub] fetch already running - skipping` | `email_ingest.py` |
| Gmail OAuth | `[gmail] Token saved to {path}` (a path, not a token) | `gmail_client.py` |

CLI tools print progress to the terminal only: `python shipment_matcher.py` prints one line per cluster (`channel {ch} cluster {txn_id}: {res} -> {shipment_ids} ({confidence})`, with the candidate score breakdown), and `replay.py` and `backfill_summary_links.py` print progress.

**Silent paths (no log):** a successful `/ingest` on the agent side (no "ingest done" line); `_notify_slack` errors (swallowed with a bare `except: pass`); file deletions in the media cleanup (only the purge count is printed).

**Dedicated error file.** `sellers/<seller name>/replay_error.log` receives the exception and traceback when a replay fails (overwritten each time). It is the only application-managed log file in the repo.

**Where the logs end up**

| Deployment | stdout and stderr destination | Rotation |
|---|---|---|
| **Docker** (`Dockerfile`, entrypoint) | One container runs agent, bot and UI, so all three interleave on the container's stdout and stderr, read with `docker logs`. The entrypoint adds `Starting aicomm-mp agent ...`, `Starting WhatsApp bot...`, `WhatsApp bot exited; restarting in 3s...`. `logs/` is created but **nothing writes to it** in this flow. | Whatever the Docker log driver does. The default `json-file` driver has no size limit unless the host sets one, and the repo has no `logging:` options. |
| **PM2** (`ecosystem.config.cjs`) | Only the bot (`wa-bot`) is defined: `out_file ./logs/out.log`, `error_file ./logs/err.log`, `log_date_format 'YYYY-MM-DD HH:mm:ss Z'`, `merge_logs: true`. The script path `dist/index.js` does not exist, so this file does not work. | None configured (no `pm2-logrotate`) |
| **Current EC2 host** (per the DevOps doc) | Started with `nohup`, logs in `~/reflow/logs/`; systemd units installed but disabled | **verify** (host not accessible) |
| **Scripts** (`start_agent.sh`, `start_bot.sh`, `start_ui.sh`) | `exec` into the foreground process, so logs go to the terminal | n/a |
| **UI (Next.js)** | stdout. Only 3 `console.error` calls exist in `ui/app` and `ui/lib` (Google auth callback, Gmail callback, cache-groups). There is no request or processing logging in the UI. | None |

No `logs/` directory exists in this working tree. **No component rotates logs.**

### 13.5 Other on-disk and cloud records

**`message_cache/` (Node).** Two writers share the tree `message_cache/<chat id with non-alphanumerics replaced by _>/<message id>.json`. `writeToCacheDir` writes a lightweight JSON for every monitored chat (`messageId`, `chatId`, `groupName`, `storedAt`, and the raw WhatsApp message body, so it includes the **message text, caption and media metadata**); the UI uses it to discover live groups. `rawMessageStore.set` writes the full serialised message, but only for chats with `captureMedia`. `runCleanup` runs at startup and every 24 h, deletes files whose `storedAt` is older than **7 days**, and also deletes files that fail to parse. RAM entries expire after 2 days. The UI's cache-groups routes and `POST /media/backfill` read it, and the UI deletes a chat's files when a live chat is deleted. It records receipt, not outcome, and is a short-term copy of raw messages.

**`media_store/` cleanup rules, in order of occurrence:**
1. After an upload, `_upload_to_s3` unlinks the local file in a `finally` if the upload succeeded.
2. The same `finally` also unlinks the file when the upload **failed**, if the file lives in `media_store/`. Files outside `media_store/` (chat-dump files under `sellers/`) are never deleted on failure.
3. `/ingest` always cleans up its message's `media_store` files in a `finally` (`_delete_leftover_media`), which covers a missing channel and errors before the upload.
4. The bot deletes the file itself when the agent returns HTTP 400 or higher, or the POST fails (admin path only).
5. `_purge_old_media` deletes top-level files in `media_store/` older than **5 days** by modification time, at startup and every 6 hours, and prints `[media-cleanup] removed {n} files older than 5 days`.

Consequence: `wa_event_documents.local_path` can point to a file that no longer exists. Deletions are not logged per file.

**S3 key layouts**

| Bucket | Key | Written by |
|---|---|---|
| Our bucket (`S3_BUCKET`) | `{S3_PREFIX}/attachments/{message_id}/{filename}` (prefix `Marketplace/stage` or `Marketplace/production`) | `_upload_to_s3` |
| Marketplace bucket (`MARKETPLACE_S3_BUCKET`) | `{MARKETPLACE_S3_PREFIX}/{message_id}/{filename}`, only for documents that go to the marketplace table | `_upload_to_s3` (4-thread pool) |
| Our bucket, email attachments | Logged as `[email-s3] uploaded {filename} -> {s3_key}` | `email_ingest.py` |
| Our bucket, bot backfill | `${S3_PREFIX}/attachments/${messageId}/${filename}` | `POST /media/backfill` |

The key is recorded in `wa_event_documents.s3_key` and `s3_url`. Presigned GET URLs are generated on read with `S3_PRESIGN_EXPIRY`. There is no local record of S3 deletion or lifecycle; bucket retention is **verify** (check the bucket's lifecycle rules in the AWS console).

**`auth_store/`** holds the Baileys session credentials: the admin session at the root, per-user sessions under `auth_store/user-<uuid>/`. It is emptied by the UI bot start and stop routes and on admin logout. It records session state, not processing.

**`sellers/` (per-chat workspace).** Holds `_chat.txt` (WhatsApp export), `members.json`, `attachments/` (resolved chat-dump files) and `replay_error.log`. It is input for replays and full runs plus the per-seller error log. No processing results are dumped there. `agent/actions_seller_4027.csv` is a one-off actions export that no code path generates (origin **verify**; it contains business data).

**Exports.** `GET /api/export?seller=<id>&type=categories|materials|deals|messages|documents|transactions` returns a CSV built on the fly (`stats_<type>.csv`), and `GET /api/results?seller=<id>` returns the same data as JSON. Nothing is stored; both are point-in-time views of `wa_events` and `wa_event_documents`. An email variant exists. There is no export of `processing_jobs` or `processed_days`.

**External compliance audit push.** `_push_audit_event` POSTs a one-element JSON array to `AUDIT_API_URL` with the event time, client type `SELLER`, client id and name, entity type `WHATSAPP_MESSAGE`, entity id (the message id), entity label (the category), actor fields, `metadata` (including the **full message text** and extracted data) and `documents` (S3 URLs, file names, document type). It runs after every **live** `/ingest` as a fire-and-forget task, only for channels with `entity_type_id == 1`, and is skipped when `AUDIT_API_URL` is empty. Timeout 10 s. A response of 400 or more, or an exception, is only printed. There is no retry, queue or local record. The example configs leave `AUDIT_API_URL` empty. **verify** the deployed value.

**Slack.** `_notify_slack` posts `*Agent - {seller_id}*` plus bullet texts to `SLACK_WEBHOOK_URL` only for summary bullets of type `document_received`, `listing_created`, `deal_finalized` or `payment_claim`, triggered only from live ingest when a summary was updated. Timeout 5 s, all errors swallowed, no local record. **verify** whether the variable is set.

### 13.6 Status and history views in the UI and API

| Endpoint or page | Source | Notes |
|---|---|---|
| `GET /api/replay/status?seller=` | In-memory `_replay_states` | Lost on restart; polled by the simulate page |
| `GET /api/replay/days?seller=` | `wa_events` dates plus `processed_days` | A per-day processed flag |
| `GET /api/run/status?seller=` | In-memory `_full_run_states` | Same progress fields as `processing_jobs`, but not read from it |
| `GET /api/transactions` | `_txn_build_states` plus `transactions` | `generated_at` is computed at request time |
| `GET /api/sellers`, `GET /api/cache-groups` (UI) | SQL on `processing_jobs` and `wa_events` | The status badge (`idle`, `running`, `done`, `error`) and `classified_messages` |
| `GET /api/actions/{id}/history` | `action_history` | Shown in the simulate pages |
| `GET /api/graph/status`, `/api/graph2/status` | `seller_graphs`, `seller_entity_graphs` | `status`, `error`, `generated_at` |
| `GET /api/results`, `/api/documents`, `/api/messages`, `/api/summary` | `wa_events`, `wa_event_documents`, `summaries` | Data views |
| `GET /health` | None | `{status: ok, timestamp}` only |
| `GET /api/email-events` (SSE) | In-memory queue (maxsize 100) | Live push of email events; not stored |

There is **no admin page listing job history, failed items or a processing log.** Job history can only be read from the database.

### 13.7 Sensitive data in logs and on disk

| Item | Where | What is exposed |
|---|---|---|
| **Full summariser prompt** | `summarizer.py` (`print(user_content)`) | Seller name, open actions, previous bullets and **the full text of every message in the batch plus the tail** (names, phone numbers, GSTINs, invoice numbers, amounts). Printed on every summary run, including every live message |
| **Full summariser JSON result** | `summarizer.py` (`print(json.dumps(parsed, indent=4))`) | Bullets and action descriptions that restate message content |
| LLM raw replies on errors | classifier and summarizer | First 200 characters of the model output |
| Audit API error text | `main.py` | First 200 characters of an external response body |
| Exception strings | Many `print(f"... {e}")` lines | Database errors can include query text or values |
| Node `Message parsed` | `ingestion/index.js` | Sender display name and group name (not text) |
| Node chat ids | `baileys-client.js` | WhatsApp group ids (`...@g.us`) |
| `ingest OK` | `multi-tenant-bot.js` | User UUID |
| `sellers/*/replay_error.log` | `main.py` | Python traceback |
| `message_cache/` JSON on disk | Bot | Raw message text, sender push name, group id, media metadata in plaintext, kept up to 7 days |
| `media_store/` files | Bot and agent | Raw documents and photos, kept up to 5 days (or until uploaded) |
| `user_gmail_tokens` table | MySQL | Per-user OAuth access and refresh tokens (the agent does not read them) |
| `[gmail] Token saved to {path}` | `gmail_client.py` | A path only |

No logger redacts anything. Older versions printed message text too (the commented-out prints in `summarizer.py`).

### 13.8 What is NOT recorded

| Gap | Evidence | Consequence |
|---|---|---|
| **Which model produced a result** | No model column on `wa_events`, `summaries`, `wa_event_documents`. Models are constants (classifier `GROQ_CLASSIFY_MODEL` default `openai/gpt-oss-120b`, summariser `openai/gpt-oss-120b`, OCR `gemini-2.5-flash`) | A model change cannot be traced per row |
| **Which prompt or version produced a result** | The resolver loads `version` but returns only text; the debug print is commented out; built-in YAML prompts have no version stamp on results | Prompt edits cannot be correlated with outputs |
| **Classifier confidence** | Returned by the classifier, but `_classify_and_save` copies only category, sub-category and extracted data | Low-confidence labels cannot be queried |
| **Classifier failures** | On any exception the classifier returns `OTHER` with confidence 0 and an `error` key, and the key is dropped on save. An out-of-vocabulary category is coerced to `OTHER`. The column defaults to `OTHER`. Reclassify writes `OTHER` the same way | A genuine `OTHER` and a failure are indistinguishable in the database; only the `[classifier] ERROR:` print shows it. Failed items cannot be found and retried |
| **Summariser failure or parse failure** | A JSON parse failure yields an empty result but a saved summary with a new `generated_at`; an LLM exception returns nothing and the replay still calls `mark_day_processed` | A day can be marked processed with missing summary content |
| **Retries** | The only retry loops are OCR 429 backoff (6 attempts) and S3 upload (3 attempts), and neither records the attempt count. No retry for the classifier, summariser, audit push, Slack, marketplace sync or the Node-to-agent POST | Transient failures are lost |
| **Per-message processing time** | No timing is captured anywhere; `prompt_test_runs.latency_ms` is never written | Latency and cost cannot be measured |
| **Dead letters or a failed-message queue** | None. Failed live messages are dropped (Node logs and deletes the media; the agent returns `status:"error"` only when no channel is found) | Lost messages leave only a log line, and the Node bot does not retry |
| **Receipt log for `/ingest`** | No row or file records that a message arrived but failed before `save_message`; a raised error becomes HTTP 500 and the bot logs only the status | Messages seen by the bot cannot be reconciled with messages stored |
| **Marketplace sync status** | No local column (`pushed_at` unused); only a print | Cannot tell which documents reached the marketplace table |
| **Audit push receipts** | No record of what was pushed or the response | Delivery cannot be proven |
| **History of category changes** | `update_message_category` overwrites | Previous labels are lost after `/api/reclassify` |
| **History of summaries and suggestions** | `save_summary` overwrites per day; the suggestion columns hold only the latest decision | No earlier versions |
| **Deletion audit** | `unmark_day_processed`, `delete_actions_for_*`, `clear_*` and the UI chat delete remove rows with no trace | No who or when for data removal |
| **Who triggered a run** | `processing_jobs` has no user id or request source | Runs cannot be attributed |
| **Per-item error text** | `processing_jobs.error` holds one message of at most 300 characters per job | Per-item errors exist only on stdout |
| **Persistent, rotated application logs** | No file logging in Python; PM2 has no rotation configured; Docker depends on host config | Logs may be lost or grow without bound |
| **`processed_days` for live messages** | `mark_day_processed` is called only from replay | No watermark of live processing |
| **Timezone consistency** | `processing_jobs` timestamps, `processed_at` and `wa_events.created_at` are UTC; `wa_events.updated_at` and `transactions` defaults follow the IST pool; `suggested_at` is UTC | Cross-table time comparisons need explicit conversion |

### 13.9 How to check

All queries run on the main database (`ai_communication`) and use columns that exist in `agent/migrations/000_schema.sql`. Replace `123` with a channel id (`channels.id`, the "seller id" of the API). `wa_events.created_at` is UTC. `NOW()` on the agent pool is IST.

```sql
-- 1. What was processed for one chat, per day, and how it was classified
SELECT DATE(created_at) AS d, category, COUNT(*) AS n
FROM wa_events WHERE seller_id = 123 GROUP BY d, category ORDER BY d;

-- 2. Was a specific message already stored?
SELECT id, category, sub_category, created_at, updated_at
FROM wa_events WHERE entity_id = '<message id>';

-- 3. Documents with no S3 copy (unrecoverable if the local file is also gone)
SELECT d.id, d.filename, e.entity_id, e.created_at
FROM wa_event_documents d JOIN wa_events e ON e.id = d.event_id
WHERE d.s3_key IS NULL;

-- 4. OCR coverage and failed or unreadable results per chat
SELECT e.seller_id, COUNT(*) AS docs, SUM(d.doc_type IS NULL) AS no_type,
       SUM(LOWER(d.doc_type) = 'unreadable') AS unreadable
FROM wa_event_documents d JOIN wa_events e ON e.id = d.event_id
GROUP BY e.seller_id;

-- 5. Documents not yet linked to a transaction cluster
SELECT COUNT(*) FROM wa_event_documents WHERE transaction_id IS NULL;

-- 6. Recent jobs for a chat, and possibly stale ones
SELECT type, status, phase, classified_messages, error, started_at, completed_at
FROM processing_jobs WHERE seller_id = 123 ORDER BY started_at DESC LIMIT 20;

SELECT id, seller_id, type, started_at FROM processing_jobs
WHERE status = 'running' AND started_at < NOW() - INTERVAL 1 DAY;
-- started_at is a UTC string and NOW() is IST: allow a 5.5 hour offset.

-- 7. Replay watermark for a chat
SELECT date_val, message_count, processed_at
FROM processed_days WHERE group_id = '<group id>' ORDER BY date_val;
-- Live chats show no rows: live ingest never writes this table.

-- 8. Action audit trail and resolution split
SELECT id, event, reason, timestamp FROM action_history WHERE action_id = '<id>' ORDER BY id;
SELECT status, resolved_by, COUNT(*) FROM pending_actions WHERE seller_id = 123 GROUP BY status, resolved_by;

-- 9. Daily summary freshness and size
SELECT window_date, generated_at, JSON_LENGTH(data, '$.summary_bullets') AS bullets,
       JSON_LENGTH(data, '$.new_actions') AS new_a, JSON_LENGTH(data, '$.resolved_action_ids') AS resolved_a
FROM summaries WHERE seller_id = 123 ORDER BY window_date DESC LIMIT 14;

-- 10. Timeline-graph links per seller (compare with the number of summaries and actions)
SELECT seller_id, COUNT(*) FROM summary_action_links GROUP BY seller_id;

-- 11. Current shipment suggestion per cluster
SELECT transaction_id, suggested_shipment_id, suggestion_confidence, suggested_at,
       JSON_UNQUOTE(JSON_EXTRACT(suggestion_signals, '$.result')) AS result
FROM transactions WHERE seller_id = 123 ORDER BY suggested_at DESC;

-- 12. Documents that should have a marketplace copy but do not
SELECT d.id, d.filename FROM wa_event_documents d JOIN wa_events e ON e.id = d.event_id
WHERE e.seller_id = 123 AND d.marketplace_file_url IS NULL AND d.s3_key IS NOT NULL;

-- 13. Possible duplicates from a replay or full run (heuristic: same chat, time and text start)
SELECT seller_id, created_at, LEFT(message_text, 60) AS txt, COUNT(*) AS n
FROM wa_events GROUP BY seller_id, created_at, LEFT(message_text, 60) HAVING COUNT(*) > 1;

-- 14. Time zone check (see risk 28)
SELECT NOW(), UTC_TIMESTAMP(), MAX(created_at) FROM wa_events WHERE seller_id = 123;
```

On the marketplace database (schema owned by the marketplace team; the column list is from `marketplace_doc_sync.py` and migration `011`, **verify** against the live table):

```sql
SELECT id, file_url, doc_type, document_cluster_id, recommended_shipment_id, recommendation_confidence
FROM mp_shipment_ocr_documents WHERE file_url IN ('<marketplace_file_url>');
```

Checks that need no SQL: `docker logs <container>` for the interleaved service logs; `ls media_store` and `ls message_cache` for the on-disk copies; the log line `[media-cleanup] removed ...` for the purge; `sellers/<name>/replay_error.log` for the last replay failure.

---

## 14. Proposed Non-Functional Targets *(proposal)*

| Dimension | Target | Gap vs today |
|---|---|---|
| Ingest durability | 0 messages lost across bot and agent restarts | Bot logs and drops on agent non-2xx or timeout (no retry or outbox), and now also deletes the downloaded media on failure, so a later retry cannot find it |
| Ingest latency (p95 to dashboard) | < 30 s text, < 90 s with OCR | The chain is synchronous. The live summary is now bounded (delta), but OCR is serialised at one call per 7 s, S3 retries sleep on the event loop, and `link_document` runs inline |
| Idempotency | Safe to replay any message | Only `UNIQUE(entity_id)`. A redelivered live message is re-OCR'd and re-classified, and its documents lose their cluster link. Replay and full run mint new ids |
| Availability | 99.5% business hours | Single host and replica. Docker adds a health check, but the image does not start as committed (§12.2). VM mode has no health-driven restart, and `/health` is a stub |
| Tenant isolation | Enforced at every tier | UI-only; the agent, the bot and the new inbound marketplace endpoint have no authentication |
| Cost | Bounded LLM spend per message | Live WhatsApp is now one classify and one bounded summarize call per message. The email seller summary and shipment summaries still grow with the day (about *k* x ceil(n/3) calls per update for shipments) |
| Traceability | Every result links to the model, prompt version and attempt that produced it, and every failure is queryable | No processing log exists (§13.8) |
| Suggestion trust | Every suggestion is traceable to a delivery state in the marketplace | No local sync status; `pushed_at` is unused |

---

## 15. Risks & Technical Debt (re-verified on `sanket_dev`)

Item numbers 1 to 25 are those of the baseline. Each is marked **Still true**, **Changed**, **Partly fixed** or **Fixed**. Items 26 and up are new on this branch.

**Critical**
1. **Plaintext and hardcoded secrets. Partly fixed.** The hardcoded AWS key and secret in `src/index.ts` (`/media/backfill`) are gone at HEAD (both bot entry files read `S3_*` from the environment), but they remain in git history, and the DevOps doc says to rotate them. Repo-root `config.yml` (Groq, Gemini, MySQL and S3 secrets) is not tracked and no code reads it, but it still sits on disk. `agent/service-account.json` is on disk, git-ignored, untracked, and no code references it. **New:** the `Dockerfile` bakes a Vertex service-account JSON (`gcp-service-account.json`) into the image, and that file name is not covered by `.gitignore`. A scan of tracked files at HEAD for key patterns found no secrets. Rotate and delete what is stale.
2. **Unauthenticated backend ports plus wildcard CORS. Still true.** The agent has `CORS allow_origins=["*"]` and the bot sends `Access-Control-Allow-Origin: *`; neither has any authentication. It matters more now that the DevOps doc publishes port 8000 on a public hostname and `POST /api/marketplace/shipment` is deliberately public (item 26).
3. **`/api/gmail/pubsub` accepts unsigned pushes. Still true.** No JWT, audience or `Authorization` check; the path is also public in the UI proxy.
4. **Message loss path. Still true, slightly worse.** The admin bot logs the failure and drops the message, the tenant bot only logs, and neither retries. The admin bot also deletes the downloaded file on failure and the agent deletes leftover media in `ingest`'s `finally`, so a failed message loses its media too.
26. **Unauthenticated inbound marketplace endpoint. New.** `POST /api/marketplace/shipment` is open on the agent and through the UI passthrough (public path `/api/marketplace`). Anyone who can reach it can insert or overwrite shipment rows, which triggers re-scoring and changes the suggestions shown to marketplace staff. Mitigation (proposal): a shared secret or signed request, and ingress limited to this path.
34. **Forgeable session cookie. New.** `wa_auth` is an unsigned UUID. The legacy value `"1"` is still accepted as admin by the proxy and the session helper, so a client can send `wa_auth=1` and become admin.

**High**
5. **Entry-point drift in the bot. Changed (partly true).** `src/index.js` is what runs (`package.json` `start`, `start_bot.sh`, the entrypoint, the UI spawn) and alone has `MultiTenantManager` and `/mt/*`. `src/index.ts` lacks both, `dist/` does not exist, `package.json` `main` and `ecosystem.config.cjs` point at `dist/index.js`. Recent fixes (env, S3 env, media cleanup, WhatsApp Web version for the admin client) were applied to both `.ts` and `.js`, so only the multi-tenant half has drifted. 83 compiled `.js`, `.d.ts` and `.map` files are tracked.
6. **Concurrent summary races. Still true.** No per-channel lock around `summarize_batch` or the apply step. The only per-channel lock is in `link_document`. With delta summaries the race is a lost update.
7. **UI deletes `auth_store` contents on admin bot start. Changed (same effect).** The four start and stop routes now delete every entry inside the directory instead of removing it. A mis-click or crash-restart still forces QR re-pairing and wipes tenant sessions.
8. **Agent started with `--reload`. Fixed.** `start_agent.sh` adds `--reload` only when `DEV=1`; the Docker entrypoint never does. `docs/README.md` still documents it as standard (§16.1).
9. **Gmail ingestion can silently skip threads. Still true.** The History cursor is in memory, a silent fetch that finds `_fetch_lock` held is dropped, the handler also skips when a fetch is marked running, and ingestion is single-mailbox. Email ingestion is reportedly off in production (**verify**).
10. **OCR is a global bottleneck. Still true.** One Gemini call per 7 s for the process (about 8 to 9 documents per minute), shared by live traffic and batch jobs; a daily-quota 429 disables OCR until restart. `OCR_CONCURRENCY` has no effect (the example config sets it to 1).
11. **Event-loop blocking. Still true, slightly worse.** The synchronous boto3 upload on the WhatsApp path now has up to 3 attempts with 2 s and 4 s sleeps plus a wait on the marketplace copy. PyMuPDF rendering is still inline.
12. **Non-atomic writes. Still true.** `autocommit=True` and no transactions: `save_message` can leave an event with no documents after a mid-write failure. A redelivery also drops the documents' `transaction_id` (item 36).
13. **Per-user prompt overrides. Changed.** The code seed was removed. `000_seed.sql` now inserts templates with the runtime slugs `classifier`, `summarizer`, `document_ocr` on new databases. If those rows exist, every non-admin user gets the seeded (older) prompts instead of the YAML prompts, with or without an override (§6.6). Batch paths and the email classifier still skip the resolver. **verify** with `SELECT id, slug FROM prompt_templates;`.
14. **Quadratic LLM cost. Partly fixed.** Live WhatsApp summaries are delta-based. The email seller summary still sends the whole day in one call per update, and shipment summaries still restart at message 0 (about *k* x ceil(n/3) calls per update). Replay is delta, with a full-day fallback.
15. **Local media deleted regardless of S3 success. Changed (worse).** After 3 failed uploads the `media_store` file is deleted anyway, so an S3 outage leaves no local copy and no `s3_key` (the OCR result and the row are still saved). Plus the 5-day purge.
27. **Email summary is not incremental; delta code is dead. New.** `_process_one` in `email_ingest.py` has no caller, and the live email path runs the legacy full-day function. Anyone reading `_process_one` would wrongly believe email summaries are delta-based.
28. **Time zone mismatch. New.** The agent pool and UI session set `time_zone='+05:30'` while `wa_events.created_at`, job timestamps and `suggested_at` are written as UTC. `NOW()` comparisons (the email source-decay age, `processing_jobs` staleness queries) can be off by 5.5 hours. **verify** with query 14 in §13.9.
29. **Docker build and entrypoint are incomplete. New.** `docker/render-config.mjs` and `docker/config.template.yaml` are missing, so the container exits at start; the build needs an untracked service-account file; there is no `.dockerignore` and no compose file (§12.2).
35. **No processing log. New.** Classifier failures are stored as `OTHER`, there is no model or prompt version, no retry record, no failed-message queue and no persisted logs (§13.8).

**Medium**
16. **`main.py` size, few tests. Changed.** `main.py` is 3092 lines and `mysql_storage.py` 1655. A test file now exists (`tests/agent/test_seller_suggestions.py`, 28 pure-function unit tests per the release notes; not run here) plus 3 bot unit tests. Nothing covers classifier post-processing, shipment-id inheritance, summary carry-forward or the `link_document` tiers.
17. **Duplicate trees and committed artifacts. Mostly fixed.** `agent/agent/`, tracked `node_modules`, `ui/.next`, the SQL dumps, `whatsapp-simulate-ui/` and `agent/storage.py` are gone. Still true: legacy root `ui/app/{seller,simulate,connect,live,entities}` pages and root `ui/app/api/*` copies, stale `docs/schema.sql`, tracked compiled `src/**/*.js`, and untracked `whatsapp-integration-core/` and its `.zip`.
18. **Bot config bug. Still true.** `ai.defaultProvider: gemini` with no `providers.gemini` block in both bot configs (dormant, so harmless today).
19. **Hand-rolled Gmail OAuth and REST client. Still true** (unchanged module).
20. **Dead event types and dormant subsystems. Still true**, slightly smaller (the storage bus listener was removed).
21. **Default admin password. Still true, broader than stated.** The agent seed falls back to `changeme123`, and three UI auth routes have their own fallback login with the same default, active even when `auth_users` is populated. Mitigated only by documentation and a REQUIRED marker in `.env_*.example`.
22. **PII in logs. Still true.** The summarizer prints full prompts and outputs on every call (§13.7).
23. **Logic gaps in derived data. Changed.** Lifecycle matching is moot (`_compute_lifecycle` is dead code and nothing updates `lifecycle_stage`, §6.7); action ordering still differs between the WhatsApp and shipment paths; the shipment summary still falls back to all messages for the date; `DELETE /api/run/stop` still leaves a `running` job row (see item 32).
24. **Fire-and-forget tasks. Still true** for audit, Slack, replay and transaction builds. The new marketplace sync and matcher tasks keep references.
25. **Knowledge-graph weaknesses. Still true.** Timeline edges depend on a manual backfill (verified by a repository-wide search for writers), the entity extraction drops the newest messages on large chats, graphs go stale with no trigger, and a restart mid-build leaves the row `generating`.
30. **Stale repo documentation. New.** `docs/README.md`, `docs/system-overview.md`, the DevOps doc and several code comments disagree with the code (§16.1).
31. **Dependency pins differ from the local environment. New.** `agent/requirements.txt` pins versions (for example `google-genai==1.10.0`, `langchain-core==0.3.84`) that differ from the checked-in `agent/venv`. Code written against newer libraries may not run on the pins. **verify** with `pip freeze` in the deployed environment.
32. **Stale `processing_jobs` rows. New (extends item 23).** A replay skipped because the day is already processed leaves a `running` row, as does Stop. The UI shows such chats as running.
33. **Schema drift and a stale schema file. New.** Four columns exist in no migration file (§8.4), there is no migration tracker, and `docs/schema.sql` still describes `sellers`.
36. **Redelivery drops cluster links and repeats paid work. New.** A redelivered live message is re-OCR'd and re-classified, and its documents lose `transaction_id` until relinked (§13.3).
37. **Suggestion engine limits. New.** An e-way bill number never matches an existing cluster in tier 1 (the cluster side of that key is always empty); marketplace sync has no local status; the matchers depend on manual `parties` links and on `MARKETPLACE_ENV` being set correctly; `marketplace_shipments` and `parties` are not owner-scoped.

---

## 16. Reconciliation & Open Questions

### 16.1 Where `docs/README.md`, `docs/system-overview.md` and code comments disagree with the code

`ARCHITECTURE.md` and the baseline's `docs/SYSTEM_DESIGN.md` no longer exist on this branch, so the baseline's correction table has no target. The code-side claims from that table still hold: `src/index.js` (not `.ts`) instantiates `MultiTenantManager` and serves `/mt/*`, there is no `dist/`, the bot control API has 4 routes plus 5 `/mt/*` routes, and the timeline graph is deterministic and depends on a manually written `summary_action_links`. An untracked `docs/SYSTEM_DESIGN.html` exists. `CLAUDE.md` still points at `docs/system-overview.md`.

| Source | Says | Code says |
|---|---|---|
| `docs/README.md` (header: last updated 2026-10-22, branch `atharva`) | `--reload` is the standard agent start | Opt-in through `DEV=1`; Docker never reloads |
| `docs/README.md` | Agent runs Python 3.11 with `venv_email` | Requirements and Docker say 3.12; `start_agent.sh` still looks for `agent/venv`, then `venv_email` |
| `docs/README.md` | Hard-coded AWS key literals in `src/index.ts` | Fixed at HEAD (still in git history) |
| `docs/README.md` | `media_store/` is never cleaned and grows without bound | 5-day purge every 6 h, deletion after upload, deletion on failure |
| `docs/README.md` | `sellers` is a compatibility view over `channels` | `000_schema.sql` has no such view, a later commit removed it, and nothing reads it. **verify** per database with `SHOW FULL TABLES LIKE 'sellers';` |
| `docs/README.md` | The UI `live-summary` POST calls an agent route that does not exist | Not re-verified |
| `docs/README.md` | Audit and Slack are off | Cannot be confirmed from the repo (**verify** the deployed values) |
| `docs/system-overview.md` | SQLite per seller, `sellers.json`, Next.js 14, Express bot, old auth and routes | All stale (the README itself labels it stale) |
| `docs/DEVOPS_DEPLOYMENT.md`, `docs/DEPLOY.md`, `config_*.example.yaml` | The Gmail poller runs inside the agent (`GMAIL_POLL_INTERVAL`) | The poll loop is commented out; email arrives only by Pub/Sub push |
| `docs/DEVOPS_DEPLOYMENT.md` | Admin "Start bot" kills the bot, deletes `auth_store/` and starts `node src/index.js` | True for the `whatsapp` route. The legacy root route runs `npm run dev:once` and kills nothing (and `npm` is a no-op in the image) |
| `docs/DEVOPS_DEPLOYMENT.md` | Mount `config_prod.yaml` as a file; compose sketch uses `venv/bin/python` | The entrypoint renders the config from a template that is not in the repo; the `Dockerfile` installs dependencies system-wide |
| `docs/RELEASE_NOTES.md` | Covers only the 2026-11-19 seller-group suggestions | Other changes since the baseline are not described there |
| `main.py` comments | "LLM-generated knowledge graph", "read all summaries", links "from live summarizer or backfill" | The timeline graph is deterministic, the entity graph reads `wa_events`, and only the backfill writes links |
| `document_extractor.py` comment | The OCR limiter is sized for the Gemini free tier (about 10 RPM) | The 7 s gap also applies on Vertex |
| `email_ingest.py` | `_generate_seller_summary_ref` is "legacy full-day one-shot (kept for compat)" | It is the path the live email flow uses; the "new" delta function in `_process_one` is dead |
| `package.json` | `main` is `dist/index.js` | `dist/` does not exist; `start` runs `node src/index.js` |

### 16.2 Questions that change the design
1. Is production a single host, a single container, or separate containers? The DevOps doc says the production EC2 host still uses the older layout with `nohup`. (Decides whether the UI-to-bot `spawn` coupling is a bug or a constraint, and which deployment section applies.)
2. Does the public agent hostname expose only `/api/marketplace/shipment` and `/api/gmail/pubsub`, or all of `:8000`? Is `/ingest` ever called from outside the box? (Decides how urgent authentication is.)
3. Where do `docker/render-config.mjs` and `docker/config.template.yaml` live, and which ALTER statements created `transactions.anchor_ts` and the `wa_event_documents` columns that no migration file contains?
4. Does each deployed database contain the three seeded `prompt_templates` rows, and so are non-admin users on the seeded prompts?
5. Expected peak: messages per minute and concurrent active chats? (Decides queue versus inline.)
6. Are the dormant Baileys-side workflows (summary reply, forwarding) on the roadmap or removable?
7. Is cross-tenant shipment grouping intended, or should `shipment_summaries`, `marketplace_shipments` and `parties` be owner-scoped?
8. Is email ingestion on in production, and should the single `token.json` mailbox become per-user?
9. Who owns the marketplace-side definition of `mp_shipment_ocr_documents` (including `recommended_sales_order_id`), and should Reflow keep a local record of what it synced (use `pushed_at` or drop it)?
10. Is a transaction lifecycle still wanted, given nothing updates `lifecycle_stage` after creation?

---

## 17. Target Architecture & Roadmap *(proposal)*

```mermaid
flowchart LR
  BOT[Bot] -->|signed POST| ING[Ingest API]
  PS[Pub/Sub JWT-verified] --> ING
  MPP[Marketplace portal] -->|signed POST| ING
  ING --> OB[(Outbox / queue<br/>SQS or Redis streams)]
  OB --> W1[Worker: OCR]
  W1 --> W2[Worker: classify]
  W2 --> W3[Worker: summarize<br/>debounced per seller]
  W2 --> W4[Worker: link, sync,<br/>suggest]
  W3 --> DB[(MySQL)]
  W4 --> DB
  W1 --> S3[(S3)]
  W1 & W2 & W3 & W4 --> PL[(processing_log)]
  UI[Next.js] --> GW[Authz gateway<br/>session to owner scope]
  GW --> API[Domain API]
  API --> DB
```

**Phase 0: Stop the bleeding (days).** Rotate the AWS key still in git history, and delete the stale `config.yml` and the unused `agent/service-account.json`. Add `gcp-service-account*.json` to `.gitignore` and stop baking it into the image. Restrict :8000 and :3001 to localhost or the VPC and expose only the two public paths. **Authenticate `POST /api/marketplace/shipment`** (shared secret or request signature, enforced at the agent and at the ingress). Verify the Pub/Sub JWT. Stop the UI from emptying `auth_store/` for tenant sessions. Remove acceptance of `wa_auth=1` and sign the session cookie. Remove the default `changeme123` fallbacks.

**Phase 1: Reliability (1 to 2 weeks).**
- **Fix the Docker entrypoint inputs:** commit `docker/render-config.mjs` and `docker/config.template.yaml` (or switch to a mounted `config_<env>.yaml`), add a `.dockerignore`, and add the bot to the health check.
- Unify the bot on one source (build `index.ts`, or delete the `.ts` tree) and fix or delete the PM2 file.
- Add retry and a local outbox on the bot's forward.
- Add a per-channel `asyncio.Lock` (or database advisory lock) around summary generation.
- Persist the Gmail History cursor and queue, rather than drop, fetches that hit the lock.
- Make `/health` check the database, Groq and Gemini reachability and the OCR breaker state.
- **Add a real processing-log table** (see Phase 2 detail) and make `processing_jobs` honest: update the row in a `finally`, handle cancellation, and close the row on the skipped-replay path.
- Keep the local file when the S3 upload fails, or hand media over through S3 first.
- Store everything in UTC and drop the session `time_zone` override, or convert explicitly.
- Add a migration tracker and put the four undocumented columns into numbered migrations.

**Phase 2: Decoupling (2 to 4 weeks).** Introduce a queue between ingest and the OCR, classify, summarize and link stages. Make ingest return 202 after a durable write of the raw event and check for an existing `message_id` before OCR. Debounce summary regeneration where it is still whole-day (email seller summary and shipment summaries). Make jobs resumable from `processing_jobs`.

**Orchestration redesign detail (Phase 2).**
- Model each stage as a durable step keyed by `(message_id, stage)` with its output persisted (`ocr_result`, `classification`), so retries and reprocessing skip finished work and stop depending on cache dicts and deleted local files.
- **`processing_log(id, message_id or document_id, stage, status, model, prompt_version, attempt, started_at, duration_ms, error)`**: one row per attempt, written by every stage, including the classifier, summariser, S3 upload and marketplace sync. This replaces the `OTHER` ambiguity, gives the missing sync status, and makes `pushed_at` unnecessary.
- Run summarization as a per-seller serialized reducer that consumes only messages newer than a stored watermark, and use the same apply order on every path. The live WhatsApp path is already delta-based, so extend it to email and shipment summaries.
- Replace the single global OCR slot with a real rate limiter sized to the actual Vertex quota, and run OCR in its own worker so live traffic is not queued behind batch jobs.
- Thread `owner_user_id`, `seller_id` and `entity_type_id` through every batch path and the email classifier, and decide deliberately whether non-admin users should get the seeded prompts.
- Record prompt id and version, model and token counts on every classification and summary, and remove prompt printing.
- Surface classifier failures as retryable errors (not `OTHER`), and use `confidence` for a review queue.
- Add a small labelled eval set per entity type to catch classifier and summarizer regressions, and one for the shipment matcher's weights and thresholds.

**Phase 3: Tenancy and structure (4 to 8 weeks).** Auth on the agent (service token from the UI, per-user claims), a tenant filter in a single data-access layer instead of per-route SQL, owner scoping for `parties`, `marketplace_shipments` and shipment summaries, split `main.py` into routers and services, remove the legacy trees. Extend `tests/agent` beyond the seller-suggestion helpers to cover classifier post-processing, shipment-ID inheritance, summary carry-forward and the `link_document` tiers.

**Phase 4: Capabilities.** Activate bot-side workflows only if wanted (query-by-chat, reply summaries). Observability: request ids from bot to agent, LLM latency and cost metrics from the processing log, per-tenant dashboards, and a failed-items admin page.
