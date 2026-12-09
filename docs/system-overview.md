# WhatsApp Agent — System Overview

> Scrap Marketplace Analytics · Powered by Recykal

---

## Table of Contents

1. [Architecture](#1-architecture)
2. [Authentication](#2-authentication)
3. [UI Routes](#3-ui-routes)
4. [API Routes](#4-api-routes)
5. [Python Agent](#5-python-agent)
6. [WhatsApp Bot (Baileys)](#6-whatsapp-bot-baileys)
7. [Data Structures & Storage](#7-data-structures--storage)
8. [End-to-End Data Flow](#8-end-to-end-data-flow)
9. [Configuration](#9-configuration)
10. [Key Use-Case Sequences](#10-key-use-case-sequences)

---

## 1. Architecture

Three services work together:

| Service | Tech | Port | Role |
|---------|------|------|------|
| **UI** | Next.js 14 + React + Tailwind | 3000 | Dashboard, auth, user workflows |
| **Agent** | Python FastAPI + Groq + Gemini | 8000 | Classification, OCR, transactions |
| **Bot** | Node.js + Baileys + Express | 3001 | Live WhatsApp connection & QR |

```
WhatsApp
   │
   ▼
Baileys Bot (port 3001)
   │ writes JSON
   ▼
message_cache/{chat_id}/*.json
   │
   ▼
Python Agent (port 8000)
   │  classify (Groq) + OCR (Gemini)
   ▼
sellers/{id}/whatsapp_agent.db  (SQLite)
sellers/{id}/results.json
sellers/{id}/transactions.json
   │
   ▼
Next.js UI (port 3000)
   │  dashboard, exports, actions
   ▼
User
```

---

## 2. Authentication

All routes are protected by a cookie-based auth layer.

### Files

| File | Purpose |
|------|---------|
| `ui/middleware.ts` | Edge middleware — redirects unauthenticated requests to `/login` |
| `ui/app/api/auth/route.ts` | `POST` sets cookie · `DELETE` clears it |
| `ui/app/login/page.tsx` | Login form |

### How It Works

1. Every request passes through `middleware.ts`
2. Public paths (`/login`, `/api/auth`) pass through freely
3. All others require the `wa_auth=1` cookie
4. On login, `POST /api/auth` validates the password, sets an httpOnly cookie (7-day TTL)
5. On logout ("Sign out" button), `DELETE /api/auth` clears the cookie and redirects to `/login`

### Credentials

| Setting | Default | Override |
|---------|---------|---------|
| Password | `recykal123` | `AUTH_PASSWORD` env var |

---

## 3. UI Routes

### `/` — Home Dashboard

**File:** `ui/app/page.tsx`

Two sections on one page:

**Live WhatsApp Groups**
- Scans `message_cache/` every 10 s via `/api/cache-groups`
- Displays group name, message count, last active time, analysis status
- Actions: Start Analysis, Resume, Update Dashboard (for new messages), View Messages, View Transactions

**Chat Dump Analysis**
- Lists sellers from `sellers.json` (source ≠ `live`)
- Actions: Process, Dashboard, Simulate, Delete, Import new dump

---

### `/login` — Login

**File:** `ui/app/login/page.tsx`

Simple password form. Calls `POST /api/auth`. Redirects to `/` on success.

---

### `/connect` — Live WhatsApp Setup Wizard

**File:** `ui/app/connect/page.tsx`

3-step flow:
1. **Name the seller** — enter display name
2. **Scan QR** — starts bot, polls `/api/bot/status` every 2 s, shows QR code
3. **Select groups & assign roles** — lists connected groups from `/api/bot/groups`, user picks groups and labels members (Seller / Executive / Other)

On finish: saves to `sellers.json` with `source: "live"` and the `chat_id`.

---

### `/seller/[id]` — Processing Page

**File:** `ui/app/seller/[id]/page.tsx`

- Upload `_chat.txt` export (via `/api/upload`)
- Label chat members (roles saved to `sellers/{id}/members.json`)
- Run full categorisation or resume from checkpoint
- Real-time progress bar (polls `/api/run?seller=X`)

---

### `/seller/[id]/dashboard` — Results Dashboard

**File:** `ui/app/seller/[id]/dashboard/page.tsx`

8 tabs:

| Tab | Content |
|-----|---------|
| Categories | Message breakdown by category |
| Materials | Material/commodity extracted data |
| Deals | Deal-finalised messages |
| Documents | Invoices, e-way bills, weight slips |
| Transactions | Grouped transaction lifecycle |
| Messages | Full classified message log with date navigator |
| AI Summary | Daily AI-generated summary bullets |
| Export CSV | 6 export types |

---

### `/live/[chatId]` — Live Group Viewer

**File:** `ui/app/live/[chatId]/page.tsx`

- Raw message view from `message_cache/`
- Search by sender / text
- Polls every 10 s for new messages
- Shows attachments

---

### `/simulate/[sellerId]` — Day-by-Day Simulation

**File:** `ui/app/simulate/[sellerId]/page.tsx`

Replays chat chronologically, day by day, for demo or QA purposes.

---

## 4. API Routes

### Auth

| Method | Route | Body | Response |
|--------|-------|------|---------|
| `POST` | `/api/auth` | `{ password }` | `{ ok: true }` + sets cookie |
| `DELETE` | `/api/auth` | — | `{ ok: true }` + clears cookie |

---

### Sellers

| Method | Route | Purpose |
|--------|-------|---------|
| `GET` | `/api/sellers` | List all sellers with status, total_messages, date_range |
| `POST` | `/api/sellers` | Create seller: `{ name, source?, chat_id? }` → returns seller object |
| `PATCH` | `/api/sellers?id=X` | Update seller fields (e.g. `input_dir`) |
| `DELETE` | `/api/sellers?id=X` | Delete seller + workspace + message cache |

---

### File Upload

| Method | Route | Purpose |
|--------|-------|---------|
| `POST` | `/api/upload?seller=X` | Upload `_chat.txt` → saved to `sellers/{id}/_chat.txt` |

---

### Members

| Method | Route | Purpose |
|--------|-------|---------|
| `GET` | `/api/members?seller=X` | Parse senders from chat, return with saved roles |
| `POST` | `/api/members?seller=X` | Save role assignments `[{ name, role }]` |

---

### Agent Orchestration (proxied to port 8000)

| Method | Route | Purpose |
|--------|-------|---------|
| `POST` | `/api/run?seller=X` | Start classification. Body: `{ resume? }` |
| `GET` | `/api/run?seller=X` | Poll progress: `{ status, phase, classified_messages, ocr_done, ... }` |
| `DELETE` | `/api/run?seller=X` | Stop running task |
| `GET` | `/api/messages?seller=X&date=Y` | Classified messages for a date |
| `GET/POST/DELETE/PATCH` | `/api/transactions?seller=X` | Transaction CRUD |
| `GET` | `/api/summary?seller=X&date=Y` | AI summary for a date |
| `GET` | `/api/documents?seller=X&date=Y` | Extracted documents (invoices, e-way bills) |
| `GET/POST` | `/api/actions?seller=X&date=Y` | Pending actions management |
| `GET` | `/api/results?seller=X` | Raw `results.json` |

---

### Export

| Method | Route | Purpose |
|--------|-------|---------|
| `GET` | `/api/export?seller=X&type=T` | Export CSV. Types: `categories`, `materials`, `deals`, `messages`, `documents`, `transactions` |

---

### Live Cache

| Method | Route | Purpose |
|--------|-------|---------|
| `GET` | `/api/cache-groups` | Scan `message_cache/`, return groups + counts + new message flags |
| `GET` | `/api/live-messages?chat_id=X&limit=500` | Raw messages from cache JSON files |

---

### Bot Control

| Method | Route | Purpose |
|--------|-------|---------|
| `GET` | `/api/bot/status` | Bot status + QR code (if waiting) |
| `POST` | `/api/bot/start` | Start Baileys bot (clears `auth_store/`) |
| `POST` | `/api/bot/stop` | Kill bot process |
| `GET` | `/api/bot/groups` | List WhatsApp groups the bot has joined |
| `POST` | `/api/bot/config` | Save seller config to bot + `sellers.json` |

---

### Replay / Simulation

| Method | Route | Purpose |
|--------|-------|---------|
| `GET` | `/api/replay/days?seller=X` | List all dates in chat |
| `POST` | `/api/replay/day` | Process a single day |
| `GET` | `/api/replay/status?seller=X` | Day-by-day processing status |

---

## 5. Python Agent

**Location:** `agent/agent/`  
**Framework:** FastAPI + aiosqlite  
**Port:** 8000

### Key Modules

| Module | Role |
|--------|------|
| `main.py` | FastAPI entry point, route definitions |
| `config.py` | Loads `config_<APP_ENV>.yaml` — API keys, DB settings, concurrency |
| `classifier.py` | Groq-based message classification (batched, 50/batch) |
| `document_extractor.py` | Gemini OCR — extract invoice, e-way bill, weight slip fields |
| `summarizer.py` | Daily summary generation (bullets + stats) |
| `storage.py` | SQLite read/write operations |
| `models.py` | Pydantic schemas for all data shapes |

### Classification Categories (Groq)

`PRICE_DISCUSSION` · `LISTING_CREATED` · `DEAL_FINALIZED` · `PAYMENT_CLAIM` · `DOCUMENT_RECEIVED` · and others

### Processing Phases (in order)

1. **Parsing** — read messages from `_chat.txt` or `message_cache/`
2. **Classification** — Groq batch classify (CLASSIFY_CONCURRENCY=20 parallel)
3. **OCR** — Gemini extracts structured data from images/PDFs (OCR_CONCURRENCY=20)
4. **Summarisation** — GPT-style daily summary + pending actions
5. **Transactions** — group related messages into transaction lifecycle objects

### Key Agent Endpoints

| Method | Endpoint | Purpose |
|--------|----------|---------|
| `POST` | `/api/run/start?seller=X` | Kick off async classification |
| `GET` | `/api/run/status?seller=X` | Return `{ status, phase, progress, error, current_batch_preview }` |
| `DELETE` | `/api/run/stop?seller=X` | Cancel task |
| `POST` | `/ingest` | Live Baileys message ingest (real-time) |

---

## 6. WhatsApp Bot (Baileys)

**Location:** project root (`index.js` / `index.ts`)  
**Framework:** Node.js + @whiskeysockets/baileys + Express  
**Port:** 3001

### Responsibilities

- Connect to WhatsApp via QR scan
- Persist session in `auth_store/`
- Write every incoming group message to `message_cache/{chat_id}/{message_id}.json`
- Serve bot status + group list to the UI via HTTP

### Message Cache File Format

```json
{
  "chatId": "120363405438171584@g.us",
  "message": { "conversation": "I have 500 kg MS scrap at ₹28" },
  "messageTimestamp": 1712000000,
  "pushName": "Raju Steels",
  "groupName": "Scrap Buyers Delhi"
}
```

---

## 7. Data Structures & Storage

### `sellers.json` (project root)

Registry of all sellers:

```json
[
  {
    "id": "jai-bajrang-steels",
    "name": "Acme Steel",
    "created_at": "2025-04-01",
    "source": "dump"
  },
  {
    "id": "scrap-king-live",
    "name": "Scrap King",
    "created_at": "2025-04-02",
    "source": "live",
    "chat_id": "120363405438171584@g.us"
  }
]
```

### Seller Workspace (`sellers/{id}/`)

```
sellers/{id}/
├── _chat.txt               # WhatsApp export (dump sellers)
├── whatsapp_agent.db       # SQLite — messages, summaries, actions, transactions
├── progress.json           # { status, phase, progress, error }
├── results.json            # { metadata, messages[] } after classification
├── transactions.json       # { transactions: [...] }
├── members.json            # [{ name, role }]
├── stats_*.csv             # Exported CSVs
└── media_store/            # Attachment files
```

### SQLite Schema (`whatsapp_agent.db`)

```sql
messages (
  message_id PK,
  timestamp, group_id, sender, sender_phone,
  text, message_type,
  category, sub_category,
  extracted_data JSON,        -- price_per_unit, quantity, material, etc.
  attachments JSON,
  created_at, updated_at
)

summaries (
  generated_at, window_date, seller,
  data JSON                   -- bullets, stats
)

processed_days (
  date, group_id, processed_at, message_count
)

pending_actions (
  id, seller, type,           -- CREATE_LISTING | PROCESS_PAYMENT | FOLLOW_UP | ...
  description, material, reference,
  status,                     -- open | resolved
  since, resolved_at, resolved_reason, resolved_by
)

transactions (
  id, seller, status, total_value,
  shipment_ids, claims, lifecycle_stage, ...
)
```

### `message_cache/` (live messages)

```
message_cache/
└── {sanitised_chat_id}/        # e.g. "120363405438171584_g_us"
    ├── {message_id}.json
    ├── {message_id}.json
    └── media_index.json
```

---

## 8. End-to-End Data Flow

### Live Chat

```
1. Baileys bot receives WhatsApp message
2. Writes JSON to message_cache/{chat_id}/{id}.json
3. UI polls /api/cache-groups every 10 s → detects new group
4. User clicks "Start Analysis"
   → POST /api/run?seller=X
   → proxied to agent POST /api/run/start
5. Agent phases: Parse → Classify (Groq) → OCR (Gemini) → Summarise → Transactions
6. Agent writes results to sellers/{id}/whatsapp_agent.db + results.json
7. UI polls /api/run?seller=X for progress bar
8. On completion, user views /seller/{id}/dashboard
```

### Chat Dump

```
1. POST /api/sellers { name }              → create seller entry
2. POST /api/upload?seller=X with file     → saves _chat.txt
3. GET  /api/members?seller=X              → parse senders
4. POST /api/members?seller=X with roles   → save roles
5. POST /api/run?seller=X                  → start classification
6. GET  /api/run?seller=X (poll)           → track progress
7. GET  /seller/{id}/dashboard             → view results
8. GET  /api/export?seller=X&type=T        → download CSV
```

---

## 9. Configuration

### Agent: `config_<APP_ENV>.yaml` (repo root; `APP_ENV` = `stage` | `prod`)

```yaml
GEMINI_API_KEY: "AIzaSy..."
GROQ_API_KEY: "gsk_..."
MYSQL_HOST: "localhost"
MYSQL_PORT: 3306
MYSQL_USER: "root"
MYSQL_PASSWORD: "..."
MYSQL_DB: "whatsapp_agent"
MESSAGE_BATCH_SIZE: 50       # messages per classification batch
OCR_CONCURRENCY: 20          # parallel Gemini OCR calls
CLASSIFY_CONCURRENCY: 20     # parallel Groq calls
```

### UI Environment Variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `AUTH_PASSWORD` | `recykal123` | Dashboard login password |
| `AGENT_URL` | `http://localhost:8000` | Python agent base URL |
| `BOT_URL` | `http://localhost:3001` | Baileys bot base URL |
| `SLACK_WEBHOOK_URL` | — | Optional Slack notifications |

---

## 10. Key Use-Case Sequences

### Onboarding a Live Seller

```
POST  /api/bot/start                         # 1. Start bot
GET   /api/bot/status (poll → qr)            # 2. Show QR
                                             # 3. User scans with phone
GET   /api/bot/groups                        # 4. List connected groups
POST  /api/bot/config { groups, members }    # 5. Save config
POST  /api/sellers { name, source:"live", chat_id }  # 6. Register
GET   /api/cache-groups (poll)               # 7. Wait for messages
POST  /api/run?seller=X                      # 8. Start classification
GET   /api/run?seller=X (poll)              # 9. Track progress
→ /seller/{id}/dashboard                    # 10. View results
```

### Importing a Chat Dump

```
POST  /api/sellers { name }                  # 1. Create seller
POST  /api/upload?seller=X  (file)           # 2. Upload _chat.txt
GET   /api/members?seller=X                  # 3. Parse members
POST  /api/members?seller=X  (roles)         # 4. Save roles
POST  /api/run?seller=X                      # 5. Classify
GET   /api/run?seller=X (poll)              # 6. Track progress
→ /seller/{id}/dashboard                    # 7. View dashboard
GET   /api/export?seller=X&type=transactions # 8. Download CSV
```
