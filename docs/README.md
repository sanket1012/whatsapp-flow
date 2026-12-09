# ReFlow — WhatsApp & Email Agent: System Documentation

Master reference for the whole system: how WhatsApp and email messages come in, what the
AI does with them, how documents are clustered and linked to stakeholder businesses, and how
we exchange data with the marketplace (shipment API, document table, shipment suggestions).

- Last updated: 2026-10-22 (branch `atharva`). Grounded in the code, not in older docs.
- No secret values appear here — only config **key names** and where they live.
- Older docs this replaces are listed in [§15](#15-other-docs-and-what-is-stale).

## Contents

1. [System at a glance](#1-system-at-a-glance)
2. [Running the system](#2-running-the-system)
3. [WhatsApp ingestion](#3-whatsapp-ingestion)
4. [Email ingestion](#4-email-ingestion)
5. [AI layer](#5-ai-layer)
6. [Document clustering](#6-document-clustering-link_document)
7. [Channels and stakeholders (business linking)](#7-channels-and-stakeholders-business-linking)
8. [Marketplace integration](#8-marketplace-integration)
9. [Data stores](#9-data-stores)
10. [Configuration and credentials](#10-configuration-and-credentials)
11. [External services](#11-external-services)
12. [UI map and authentication](#12-ui-map-and-authentication)
13. [Operations runbook](#13-operations-runbook)
14. [Known issues and security notes](#14-known-issues-and-security-notes)
15. [Other docs and what is stale](#15-other-docs-and-what-is-stale)

---

## 1. System at a glance

```
 WhatsApp groups                          Gmail inbox (one shared mailbox)
       │                                          │  Pub/Sub push → ngrok → agent
       ▼                                          ▼
 ┌──────────────┐  POST /ingest   ┌────────────────────────────────────────────┐
 │ Bot (Node,   │ ──────────────► │ Agent (Python FastAPI, :8000)              │
 │ Baileys)     │                 │  • classify (Groq)      • OCR (Gemini/Vertex)│
 │ :3001        │                 │  • summaries & actions  • cluster documents │
 └──────────────┘                 │  • marketplace doc sync • shipment suggestion│
       ▲  QR / groups / config    └──────┬───────────────┬───────────────┬──────┘
       │                                 │               │               │
 ┌──────────────┐  MySQL (direct)  ┌─────▼─────┐   ┌─────▼─────┐   ┌─────▼──────────────┐
 │ UI (Next.js, │ ───────────────► │ MySQL     │   │ AWS S3    │   │ Marketplace MySQL  │
 │ "ReFlow")    │  + proxies to    │ ai_comm.. │   │ your-docs-bucket  │   │ mp_shipment_ocr_   │
 │ :3000        │  agent & bot     └─────▲─────┘   └───────────┘   │ documents          │
 └──────────────┘                        │                         └────────────────────┘
                                         │ parties (offline sync)
                              Stakeholders DBs (prod via SSH bastion, stage direct)

 Marketplace ──POST /api/marketplace/shipment──► agent (marketplace_shipments)
```

| Component | Tech | Where | Port |
|---|---|---|---|
| **UI ("ReFlow")** | Next.js 16 (app router), React 18, Tailwind, mysql2 | `ui/` | 3000 |
| **WhatsApp bot** | Node ≥ 20, Baileys | `src/` (runs `src/index.js`) | 3001 |
| **Agent** | Python 3.11, FastAPI, aiomysql | `agent/` (`main.py`) | 8000 |
| **Main DB** | MySQL 8.4 `ai_communication` | this host | 3306 |
| **Marketplace DB** | MySQL `marketplace` (stage) | 192.0.2.20 | 3306 |
| **Stakeholders** | MySQL `stakeholders` (prod replica / stage) | via bastion / 192.0.2.20 | 3306 |
| **Object storage** | AWS S3 bucket `your-docs-bucket` | ap-south-1 | — |

Key ideas:
- **Channel** = one WhatsApp group or one email thread (table `channels`). Everything
  (messages, documents, summaries, actions, clusters) hangs off `channels.id` — still named
  `seller_id` in most tables for historical reasons.
- **Party** = an external business from the stakeholders DB: a **seller** (`vendor_details.id`)
  or a **buyer** (`customer_details.id`). Channels are linked to parties (`channel_parties`).
- **Cluster** = documents of the same load/truck grouped into one `transactions` row.
- **Shipment** = what the marketplace sends us; buyer-group clusters are matched to shipments.

---

## 2. Running the system

| Service | Start | Notes |
|---|---|---|
| Agent | `cd agent && venv_email/bin/python -m uvicorn main:app --host 0.0.0.0 --port 8000 --reload` (or `./start_agent.sh`, which picks python from pyenv/system) | `--reload`: **every saved `agent/*.py` goes live immediately** and restarts the worker (in-memory run/replay state and background tasks are lost) |
| UI | `cd ui && npm run dev` (port 3000) | Reads the repo-root `config_<env>.yaml` directly; `next.config.mjs` loads the root `.env_<env>` |
| Bot | `node src/index.js` from the repo root (`npm start` / `npm run dev`) — normally **spawned by the UI** (admin "Start bot") | Reads `config/default_<env>.yaml` + root `.env_<env>` |
| ngrok | `ngrok http 8000` | Public URL for Gmail Pub/Sub pushes; started by hand |
| Stakeholders tunnel | see [§13](#13-operations-runbook) | Only needed to sync production parties |

- None of these are supervised (no pm2/systemd). `ecosystem.config.cjs` (pm2 → `dist/index.js`) is
  **stale** — `dist/` does not exist.
- Python deps: `agent/requirements.txt` (direct dependencies, pinned to the running versions).
- Production: `setup.sh`, `migrate_db.sh` and `start_agent.sh` / `start_ui.sh` / `start_bot.sh` —
  see [`DEPLOY.md`](DEPLOY.md).
- All app config lives in **`config_<env>.yaml` at the repo root** (gitignored), where `<env>` is
  `APP_ENV` (`stage` by default, `prod` in production) — see [§10](#10-configuration-and-credentials).
- Branches: work on a personal branch (e.g. `atharva`) → merge into **`stage`** (deployed with
  `APP_ENV=stage`) → merge `stage` into **`production`** (deployed with `APP_ENV=prod`).

---

## 3. WhatsApp ingestion

### 3.1 The bot (`src/`)

- **Runs `src/index.js`** (hand-maintained; has drifted from `src/index.ts` — only the `.js` has
  multi-tenant `/mt/*` routes).
- **Login:** Baileys multi-file auth in `auth_store/`; QR shown via `GET /status`; reconnect with
  backoff; on logout `auth_store` is wiped and a new QR is needed.
- **Which groups:** `config/default_<env>.yaml` (`default_stage.yaml` / `default_prod.yaml`)
  - `chats`: `alias → {id: <group JID>, name}` (alias = `channels.id`)
  - `worlds`: `<channels.id> → {chats, workflows: [{type: capture, captureMedia: true}]}`
  - Only chats referenced by a world are monitored; the UI connect flow adds them via the bot's
    `POST /config` (hot reload).
- **Per message** (`src/ingestion/index.js`): parse → save raw JSON to
  `message_cache/<chat>/<id>.json` (**7-day rolling cache**, not an archive) → download media to
  `media_store/` → **`POST {AGENT_URL}/ingest`** (fire-and-forget, **no retry**).
- **Payload to `/ingest`:** `message_id` (`false_<jid>_<key>`), `timestamp` (UTC ISO), `group_id`,
  `sender`, `sender_phone` (may be a WhatsApp LID, not a phone number), `text`, `message_type`,
  `attachments[{filename, mimetype, local_path}]`; multi-tenant adds `owner_user_id`.
- **Multi-tenant mode** (`src/multi-tenant-bot.js`): one Baileys session per non-admin user
  (`auth_store/user-<uuid>/`), forwards **all** of that user's groups, full history sync.
- **Bot HTTP API (:3001, no auth):** `GET /status`, `GET /groups`, `POST /config`,
  `POST /media/backfill`, `/mt/start|status|groups|disconnect|logout?user=<uuid>`.
  Start/stop are UI routes (`/whatsapp/api/bot/start|stop`) that kill/spawn the process.

### 3.2 Live ingest in the agent — `POST /ingest` (`agent/main.py`)

1. **Resolve the channel** by `group_id` (`channels.external_ref`). Unknown admin group → error;
   unknown multi-tenant group → a channel is auto-created for that owner.
2. **`_classify_and_save`**:
   1. **OCR** each image/PDF attachment (Gemini) — [§5.2](#52-document-parsing-ocr).
   2. **Upload to S3** (`{S3_PREFIX}/attachments/{message_id}/{filename}`); local file deleted.
   3. **Classify** the message (Groq) with OCR summaries inlined — [§5.1](#51-message-classification).
   4. **`save_message`** → upsert `wa_events` (unique `entity_id`), re-insert `wa_event_documents`.
   5. **Cluster** each document with keys → `link_document` ([§6](#6-document-clustering-link_document)).
   6. **Marketplace sync** (background, same task): write the document to
      `mp_shipment_ocr_documents`, then re-score the cluster's **shipment suggestion**
      ([§8](#8-marketplace-integration)).
3. **Audit push** to `AUDIT_API_URL` (disabled — key not set).
4. **Live summary**: this message + the 3 previous ones → summarizer → actions and today's
   summary ([§5.3](#53-summaries-and-actions)). Optional Slack post (`SLACK_WEBHOOK_URL`, not set).

### 3.3 Chat-export (dump) ingestion

- **Upload** a WhatsApp export (`_chat.txt` or `.zip`) on the channel page →
  `sellers/<channel name>/_chat.txt` (or set `channels.input_dir`).
- **Parser** (`main.py`): iOS `[dd/mm/yy, hh:mm:ss]` and Android `d/m/yy, h:mm - ` formats; the
  **day/month order is decided per file** (any date part > 12), default day-first. System lines
  ("added", "changed the", …) are dropped.
- **Full run** (`POST /api/run/start`): clears the channel's data → parse → OCR all attachments
  (`OCR_CONCURRENCY`) → classify in batches (`MESSAGE_BATCH_SIZE`, `CLASSIFY_CONCURRENCY`) → save.
  No summaries, no marketplace sync.
- **Per-day replay** (simulate page, `POST /api/replay/day`): classify + summarise one day in
  batches of 3, then mark the day processed.
- Differences from live: new uuid message ids (re-runs duplicate), no phone numbers, timestamps
  are IST wall-clock stored as UTC, no marketplace sync/suggestions.

---

## 4. Email ingestion

Code: `agent/email_agent/` (`email_ingest.py`, `gmail_client.py`, `classifier.py`); routes are
registered into the same agent process on :8000.

### 4.1 Gmail access
- **One shared mailbox**, read-only (`gmail.readonly`): OAuth client
  `agent/email_agent/credentials.json` + token `agent/email_agent/token.json` (auto-refreshed).
- The UI's per-user "Connect Gmail" (entities page) stores tokens in `user_gmail_tokens`, but
  **the agent never reads them** — per-user mailboxes are not ingested.

### 4.2 How new emails are found
- **Pub/Sub push (active):** the agent registers `users/me/watch` on `GMAIL_PUBSUB_TOPIC` at
  startup and every 6 days (or `POST /api/gmail/watch`). Gmail → Pub/Sub → push to
  **`POST /api/gmail/pubsub`** on the agent (public URL via ngrok) → History API → new thread ids
  → fetch pipeline.
- **Polling: disabled** (`_gmail_poll_loop` commented out in `start_background_tasks`).
- **Manual:** `POST /api/fetch-emails` (optionally one `shipment_id`) — API only, no UI button.
- **Filter:** Gmail query `EMAIL_SH_QUERY` (SH0…SH9, SH-) + regex `SH-?\d{5,12}` on subject/body.

### 4.3 What happens to an email thread
1. **Thread → channel**: one channel per Gmail thread (`channels.external_ref` = thread id),
   named after the subject, entity type `marketplace-shipment` (`EMAIL_ENTITY_SLUG`).
2. Each message → `wa_events` (`event_source='email'`, `entity_id` = Gmail message id).
3. **SH ids** from the classifier + regex, else inherited from the parent/thread →
   `metadata.shipment_ids` (drives per-shipment summaries, not the channel).
4. **Attachments** → S3 + OCR (same extractor as WhatsApp; Excel/CSV also supported here;
   `ENABLE_DOCUMENT_EXTRACTOR` only affects this path).
5. **Classification** (Groq, email prompt) → category / sub_category.
6. **Clustering: skipped** — `link_document` only runs for seller/buyer groups, so email
   documents get no cluster.
7. **Marketplace sync** for every document (`channel='email'`).
8. **Summaries**: per channel and per SH id (`shipment_summaries`).
9. **Status decay** (every 30 s): channel status `live` (today) / `recent` (≤ 30 days) / `dump`.

---

## 5. AI layer

| Use | Provider | Model | Code |
|---|---|---|---|
| WhatsApp classification | Groq (langchain-groq) | `openai/gpt-oss-120b` (`GROQ_CLASSIFY_MODEL`) | `agent/whatsapp_agent/classifier.py` |
| Email classification | Groq | same | `agent/email_agent/classifier.py` |
| Summaries & actions | Groq | `openai/gpt-oss-120b` | `agent/summarizer.py` |
| Document OCR / extraction | Gemini via **Vertex AI** (service account) | `gemini-2.5-flash` | `agent/document_extractor.py` |
| Entity graph (graph2) | Gemini | `gemini-2.5-flash` | `agent/main.py` |
| Summary↔action link backfill | Gemini | `gemini-2.5-flash` | `agent/backfill_summary_links.py` |

Gemini client: `document_extractor.get_client()` — Vertex when `VERTEX_CREDENTIALS` is set
(current setup; the Gemini API key has been invalid since 2026-09-04), else `GEMINI_API_KEY`.

### 5.1 Message classification
- One message per call on live ingest; batched on dump runs.
- Prompt chosen by entity slug (`whatsapp_agent/prompt_map.yml` → `prompts.yml`,
  `prompts_internal.yml`, `prompts_product.yml`), or a per-user DB prompt for non-admin owners.
- Categories (seller/buyer prompt): `PRICE_NEGOTIATION, DEAL_FINALIZATION, LISTING_CREATION,
  LISTING_APPROVAL, DOCUMENT_SHARING, DOCUMENT_REQUEST, LOGISTICS_UPDATE, SHIPMENT_CREATION,
  DEDUCTION_DISCUSSION, PAYMENT_CLAIMS, APP_ISSUES, OTHER` (internal/product/email prompts have
  their own sets).
- Stored in `wa_events.category`, `sub_category`; extracted data (material, quantity, invoice,
  vehicle, SH id …) in `wa_events.metadata`.

### 5.2 Document parsing (OCR)
- **Inputs:** JPEG/PNG/WebP/GIF, PDF (**first page only**), Excel/CSV (email only). The type is
  sniffed from file bytes.
- **Prompt:** `agent/prompts.yml` → `extractor.system_prompt` (images/PDF), `extractor.excel_prompt`.
- **Document types:** `truck_photo_front, truck_photo_back, weighbridge_empty, weighbridge_full,
  eway_bill, lr_copy, sales_invoice, seller_invoice, back_purchase_invoice, aggregator_invoice,
  debit_note, credit_note, gst_document, auction_catalogue, other, unreadable`.
- **Canonical fields** (examples): `sh_id, invoice_number, eway_bill_number, lr_number,
  vehicle_number, seller_*/buyer_* (name, gstin …), material_name, gross/tare/net_weight_kg,
  quantity_kg, rate_per_kg_inr, total_amount_inr, document_date, weighment_date`.
- **Stored** in `wa_event_documents`: `doc_type, invoice_number, ewb_number, vehicle_number,
  material, quantity_kg, rate_per_kg, total_amount, sh_id, doc_date, raw_text (summary),
  ocr_content`. The full `fields` map is only passed to the marketplace sync (`ocr_fields`).
- **Rate limit:** one Gemini call at a time, ≥ 7 s apart (~8.5/min), retries on 429; a "daily
  quota" error disables OCR until restart. Failures are stored as `Unreadable`.

### 5.3 Summaries and actions
- **Batching:** live = the new message + 3 previous as context; replay/shipment = batches of 3.
- **Context sent:** yesterday's summary only, today's bullets (last 30 in the prompt; all kept
  in the DB), open actions updated/created in the last 10 days, recent messages.
- **Output:** new/updated bullets, new/updated/resolved actions → `summaries` (per channel per
  day), `shipment_summaries` (per SH id, email), `pending_actions`, `action_history`.
  Duplicate actions are suppressed by (type, referenced SH/DN ids).
- `summary_action_links` is only filled by `backfill_summary_links.py` (Gemini).

### 5.4 Prompt system
- YAML prompts (loaded at start) + DB prompts: `prompt_templates` (slugs `classifier`,
  `summarizer`, `document_ocr`) and `user_prompts` (scopes: group → entity → user default,
  versioned). `agent/prompt_resolver.py` resolves them **only for non-admin owners**.
- Edited in the UI at `/settings/prompts` (`ui/app/api/prompts/*`).

### 5.5 Graphs
- `/api/graph` — deterministic date→bullet→action graph (`seller_graphs`).
- `/api/graph2` — Gemini entity/relationship graph from raw messages (`seller_entity_graphs`);
  UI page `/whatsapp/seller/[id]/graph2`.

---

## 6. Document clustering (`link_document`)

`agent/link_document.py`, called for every stored document that has at least one key.

- **Scope:** channels with entity `marketplace-seller` or `marketplace-buyer` only.
- **Keys:** invoice number, vehicle number, e-way bill, SH id — normalised (upper-case, spaces,
  hyphens, dots and slashes removed: `DL-1-MA-1745` = `DL1MA 1745`).
- **Tiers** (first hit wins):
  1. exact key match against the channel's active transactions;
  2. heuristic: same material within 72 h — **only** when the document has no hard key;
  3. otherwise create a new transaction (cluster).
- Result: `wa_event_documents.transaction_id` (= `document_cluster_id` in the marketplace table).
- Documents can be moved between clusters in the dashboard Transactions tab
  (`PATCH /api/transactions`); both clusters are then re-scored for shipment suggestions.

---

## 7. Channels and stakeholders (business linking)

### 7.1 Data model
| Table | Role |
|---|---|
| `channels` | One row per WhatsApp group / email thread / uploaded chat. `external_ref` = chat JID or Gmail thread id; `status` = live/recent/dump; `entity_type_id`; `owner_user_id`; `channel_type` is generated from `external_ref`. Legacy columns `seller_id`, `seller_name`, `marketplace_seller_id` are deprecated. |
| `entity_types` | Channel category (`marketplace-seller`, `marketplace-buyer`, `marketplace-shipment` (email), `marketplace-internal`, `-product`, `-transporter`, `epr-*` …) |
| `parties` | Businesses copied from stakeholders. `source` = `stakeholders` (production) or `stakeholders_stage`; `party_type` = `seller` (`vendor_details.id`) / `buyer` (`customer_details.id`); `party_id`; name, vertical, status (COMPLETED/DRAFT/IN_REVIEW) |
| `channel_parties` | Channel ↔ party links: `role`, `match_method` (manual / relink_open_marketplace / marketplace_fallback), `linked_by`, `linked_at` |

History: until migration 008 the registry was the `sellers` table (built from a spreadsheet).
Now `channels` is the source of truth, `sellers` is a **compatibility view** over it, and the
old table is kept as `sellers_legacy` (migrations 006–008).

### 7.2 Environments
- **Production** parties: stakeholders replica `192.0.2.30`, reached through the SSH bastion.
- **Stage** parties: `192.0.2.20` (same host as the stage marketplace DB), direct.
- Scope copied: `business_vertical IN ('Open Marketplace','Marketplace')` and
  `status IN ('COMPLETED','DRAFT','IN_REVIEW')`.
- Sync is **manual**: `python migrate_channels_parties.py --env prod|stage` (see [§13](#13-operations-runbook)).
  New stakeholder parties do not appear until the next sync.

### 7.3 Connect flow (UI `/whatsapp/connect`)
1. Scan the QR (admin bot) or use the user's own session.
2. Pick one WhatsApp group; pick a business in the picker — vertical, **Seller / Buyer**, search
   by name / id / mobile — or "Skip, link later". The picker only lists this deployment's
   businesses: `APP_ENV=prod` → production stakeholders, otherwise stage (enforced by
   `/whatsapp/api/parties`).
3. Finish → creates the `channels` row (or reuses the caller's channel with the same name and moves
   it to this entity type), adds the group to the bot config, writes `channel_parties`. The entity
   type is looked up by slug: the caller's own, then the global admin's; admins can also use
   another user's.

The group list hides groups that are already live **and** linked to a business, so a group that was
unlinked (or connected with "Skip, link later") is listed again to link a business; its history is
kept. Unlinking does not stop monitoring — that is controlled by the bot config.

The channel page (`/whatsapp/seller/[id]`) has a **Linked Business** card to change, add or unlink.

---

## 8. Marketplace integration

### 8.1 Shipment API (inbound)
- `POST /api/marketplace/shipment` — **open, no token** (UI route proxies to the agent;
  `agent/marketplace_shipments.py`).
- Body: `shipment_id`, `seller_id` (= stakeholders **`vendor_details.id`**), `seller_name`,
  `buyer_id` (= **`customer_details.id`**), `buyer_name`, `vehicle_number`, `material`,
  `quantity_kg` (or `quantity_mt`), optional `status`.
- Stored in `marketplace_shipments` (upsert by `shipment_id`; `raw_payload` kept). A push
  triggers a background re-score of that buyer's document clusters ([§8.3](#83-shipment-suggestion-buyer-groups)).

### 8.2 Document table (outbound) — `marketplace.mp_shipment_ocr_documents`
Written by `agent/marketplace_doc_sync.py` for every document in seller, buyer and shipment
(email) channels that has an S3 URL. Rows are matched on `file_url`.

| We write | Source |
|---|---|
| `file_url`, `file_name`, `file_size`, `mime_type` | S3 URL / file metadata |
| `doc_type` | Mapped to their enum: `TRUCK_FRONT_PHOTO, TRUCK_BACK_PHOTO, EMPTY_WEIGHTBRIDGE, FULL_WEIGHBRIDGE, LR_COPY, SELLER_INVOICE, SELLER_EWAY_BILL, GATE_ENTRY_PASS, GOODS_DELIVERY_NOTE, ERP_PURCHASE_ORDER, DEBIT_NOTE, PAYMENT_ADVICE, PAYMENT_RECEIPT, SELLER_POD, QC_REPORT`; other types upper-snake-case (`OTHER`, `GST_DOCUMENT` …) |
| `ocr_fields` | Gemini `fields` JSON |
| `seller_id` / `buyer_id` | The channel's linked party (`vendor_details.id` / `customer_details.id`, stage or prod) |
| `document_cluster_id` | Our cluster (`transactions.transaction_id`) |
| `recommended_shipment_id`, `recommendation_confidence` | The buyer-group **shipment suggestion** for the document's cluster ([§8.3](#83-shipment-suggestion-buyer-groups)); empty otherwise. An SH number read from a document is not used |
| `mobile_number`, `sent_by` (`buyer_poc`/`seller_poc`), `channel` (whatsapp/email), `sent_at` | Message metadata |

Owned by the marketplace (never written by us): `confirmed_shipment_id`, `confirmed_doc_type`,
`updated_at`, `updated_by`, `is_tagged`.

### 8.3 Shipment suggestion (buyer groups)

`agent/shipment_matcher.py`. Documents don't carry SH numbers, so every buyer-group cluster is
matched to the shipments the marketplace pushed. An SH-like value the extractor reads from a
document (or its filename) is ignored for the recommendation.

**Flow**
1. Shipment pushed (buyer = `customer_details.id`).
2. Buyer shares documents in their WhatsApp group (linked to that buyer, Stage).
3. Documents are OCR'd and clustered (mostly by vehicle).
4. The cluster is compared with the buyer's shipments received **15 days before → 2 days after**
   its first document (environment = `MARKETPLACE_ENV`, default `stage`). Shipments are skipped when:
   - the marketplace marks them closed (`marketplace.mp_shipment.status` = COMPLETED,
     ORDER_COMPLETED, CANCELLED, REJECTED);
   - they are **fully tagged**: a full weighbridge slip and a goods delivery note are both already
     confirmed to them in `mp_shipment_ocr_documents` (the type the person chose when tagging
     counts). Exception: a shipment stays a candidate if one of this cluster's own documents is
     tagged to it.
5. The best shipment is written to every document row of the cluster.

**Score:** every candidate shipment gets a score from 0 to 1, the weighted sum of four signals
(each 0–1). Similarity = 1 − normalised edit distance, and counts only from 0.80 up (below → 0).

| Signal | Weight | How it is scored |
|---|---|---|
| Vehicle | 0.60 | Plate similarity after normalising + OCR digit fixes (e.g. `DLIM B 0417` = `DL-1-MB-0417`); one wrong character still counts (~0.89) |
| Quantity | 0.20 | 1 when a document weight equals the shipment quantity, falling linearly to 0 at 10 % difference. Debit/credit/payment documents don't count |
| Seller name | 0.15 | Best similarity of the shipment's seller name (legal suffixes dropped, spaces ignored) to a run of words in the documents' text, so `RECMET ALLOY` / `RECMETALLOYS` match `RECMET ALLOYS PVT LTD` |
| Material | 0.05 | Material word overlap |

The best-scoring shipment is suggested when its score is **≥ 0.15**; the score is the confidence.
Typical scores: vehicle + quantity + seller + material 1.00, vehicle + quantity 0.80, vehicle only
0.60, quantity + seller 0.35, quantity only 0.20, seller only 0.15.

**Tie-break** — when several shipments share the best score:
1. The same document (type + number) is already confirmed to one of them → that shipment,
   max(score, 0.85) (the score, and all of them, if it is confirmed to several).
2. Otherwise drop shipments that already have a confirmed document of the same type; all the rest
   are suggested at the score, best pick first: the newest shipment received before the documents
   (else the newest).
3. Nothing left → no suggestion.

Every candidate's score and signals are kept in `transactions.suggestion_signals.candidates`.

**Triggers:** document synced or relinked, document moved in the UI, shipment pushed, and the
backfill `python shipment_matcher.py [--dry-run] [--channel ID]`.
**Recorded** on `transactions.suggested_shipment_id / suggestion_confidence /
suggestion_signals (why) / suggested_at`. Rows a person confirmed are never changed.
Short tester version: [`shipment_suggestion_test_guide.md`](shipment_suggestion_test_guide.md).

---

## 9. Data stores

### 9.1 Main MySQL — `ai_communication` (this host, `MYSQL_*`)

| Table | Purpose |
|---|---|
| `wa_events` | One row per WhatsApp message or email (`entity_id` unique; `seller_id`/`client_id` = channel; category, metadata, `created_at` **UTC**) |
| `wa_event_documents` | One row per attachment: file, OCR fields, `s3_key/s3_url`, `transaction_id` |
| `transactions` | Document clusters (+ shipment suggestion columns) |
| `channels` | Channel registry (source of truth); `sellers` = view; `sellers_legacy` = old table |
| `parties`, `channel_parties` | Stakeholder businesses and channel links |
| `entity_types` | Channel categories (per owner) |
| `marketplace_shipments` | Shipments pushed by the marketplace (`received_at` **IST**) |
| `summaries`, `shipment_summaries` | Daily summaries per channel / per SH id |
| `pending_actions`, `action_history` | Action items and their history |
| `summary_action_links` | Bullet ↔ action links (backfill only) |
| `users`, `group_members` | Chat participants and their roles per channel |
| `auth_users` | UI logins (bcrypt, Google sub, role admin/user) |
| `user_gmail_tokens` | Per-entity Gmail tokens from the UI (secret; unused by the agent) |
| `bot_instances`, `processing_jobs`, `processed_days` | Bot status, job progress, replayed days |
| `seller_graphs`, `seller_entity_graphs` | Cached graphs |
| `prompt_templates`, `user_prompts`, `prompt_test_runs` | Prompt system |

- **Schema** = `docs/schema.sql` (old dump, stale) + `agent/migrations/004…009`. `*.sql` is
  gitignored — migrations must be added with `git add -f`.
- **No foreign keys on channel ids** (dropped in 008; the app user lacks REFERENCES).
- **Time zones:** the server is IST, so `NOW()`/defaults are IST; the agent writes UTC
  (`wa_events.created_at`, `transactions.anchor_ts`). Convert when comparing.

### 9.2 Marketplace DB — `marketplace` @ 192.0.2.20 (`MARKETPLACE_DB_*`)
Stage marketplace. We only touch `mp_shipment_ocr_documents` ([§8.2](#82-document-table-outbound--marketplacemp_shipment_ocr_documents)).
An empty `MARKETPLACE_DB_HOST` disables the sync.

### 9.3 Stakeholders DBs (read-only)
`vendor_details` (sellers) and `customer_details` (buyers); read only by
`migrate_channels_parties.py`. Production via bastion tunnel, stage direct ([§7.2](#72-environments)).

### 9.4 S3 (`S3_*`)
Bucket `your-docs-bucket` (ap-south-1), prefix `S3_PREFIX` (`Marketplace/stage`). Key layout
`{S3_PREFIX}/attachments/{message_id}/{filename}`. Stored URLs are unsigned; the UI/API serve
presigned URLs (`S3_PRESIGN_EXPIRY`, 1 h).

### 9.5 Local disk (all gitignored)
`auth_store/` (WhatsApp sessions — secret), `message_cache/` (7-day raw cache), `media_store/`
(media, grows unbounded), `sellers/<name>/` (chat uploads, attachments, members.json),
`sellers_namechanged/` (old SQLite era), `backups/`, root `*.sql` dumps (old DB).

---

## 10. Configuration and credentials

`APP_ENV` (`stage` | `prod`, default `stage`) picks the files: `config_<env>.yaml`, `.env_<env>`
and `config/default_<env>.yaml`. Templates: `config_<env>.example.yaml`, `.env_<env>.example`.

All in **`config_<env>.yaml` at the repo root** (gitignored), read by `agent/config.py` and by the UI.

| Keys | Purpose | Secret |
|---|---|---|
| `GROQ_API_KEY` | Groq (classification, summaries) | yes |
| `GEMINI_API_KEY` | Gemini fallback (currently invalid) | yes |
| `VERTEX_CREDENTIALS`, `VERTEX_PROJECT`, `VERTEX_LOCATION` | Vertex AI service-account file path, project, location | file is secret |
| `MYSQL_HOST/PORT/USER/PASSWORD/DB` | Main DB (agent + UI) | password |
| `S3_BUCKET/REGION/PREFIX/PRESIGN_EXPIRY`, `S3_ACCESS_KEY/SECRET_KEY` | S3 | keys |
| `MARKETPLACE_DB_HOST/PORT/USER/PASSWORD/NAME` | Marketplace document table | password |
| `MARKETPLACE_ENV` | `stage`/`prod`: which parties the shipment suggestion uses (default `stage`) | no |
| `STAKEHOLDERS_DB_USER/PASSWORD/NAME`, `STAKEHOLDERS_SSH_*`, `STAKEHOLDERS_DB_HOST/PORT` | Production stakeholders via bastion | password, key |
| `STAKEHOLDERS_STAGE_DB_HOST/PORT/USER/PASSWORD/NAME` | Stage stakeholders | password |
| `EMAIL_ENTITY_SLUG`, `EMAIL_SH_QUERY`, `GMAIL_PUBSUB_TOPIC`, `GMAIL_POLL_INTERVAL` | Email ingestion | no |
| `MESSAGE_BATCH_SIZE`, `OCR_CONCURRENCY`, `CLASSIFY_CONCURRENCY`, `ENABLE_DOCUMENT_EXTRACTOR` | Throughput / switches | no |
| `AUDIT_API_URL` | Compliance audit push (not set → off) | maybe |
| `APP_ORIGIN`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | UI Google login / Gmail connect | secret |

Unused keys still in the stage config: `GOOGLE_API_KEY`, `GOOGLE_OAUTH_PROJECT_ID`,
`GOOGLE_OAUTH_JS_ORIGINS`.

**Environment variables** (one root `.env_<env>` for all three): agent `GROQ_CLASSIFY_MODEL`,
`SLACK_WEBHOOK_URL`, `AUTH_USERNAME/AUTH_PASSWORD` (default admin seed); UI `AGENT_URL` (default
`http://localhost:8000`), `NEXT_PUBLIC_API_URL`, `AUTH_USERNAME/AUTH_PASSWORD`; bot
`AGENT_URL`, `S3_*`. The bot URL is hard-coded in the UI (`http://localhost:3001`).

**Credential files (gitignored):** `config_<env>.yaml`, `agent/email_agent/credentials.json` +
`token.json` (Gmail), the Vertex service-account JSON (`VERTEX_CREDENTIALS`, outside the repo),
`stakeholders_bastion_key`, `auth_store/`, root `.env_<env>`.

---

## 11. External services

| Service | Used for |
|---|---|
| **Groq** | Message classification and summaries |
| **Google Vertex AI (Gemini)** | OCR, entity graph, link backfill (service account; quota shared with ai-services) |
| **Gmail API + Cloud Pub/Sub** | Email ingestion (one mailbox, push notifications via `GMAIL_PUBSUB_TOPIC`) |
| **Google OAuth** | UI "Sign in with Google" and per-entity Gmail connect |
| **AWS S3** | Attachment storage |
| **Marketplace** | Calls our shipment API; reads our document table |
| **Stakeholders DB** | Source of seller/buyer businesses (prod via bastion `198.51.100.10`, stage direct) |
| **ngrok** | Public URL for the agent (Pub/Sub push) |
| Audit API, Slack | Optional, both off |

Public UI host: `https://staging.example.com` (`APP_ORIGIN`).

---

## 12. UI map and authentication

**Sections**
- `/email/entities` — landing page: entity types (WhatsApp and email), Gmail connect.
- `/whatsapp?entity=<slug>` — dashboard: live groups first (newest message first), then uploads
  with messages; connect, upload, run analysis.
- `/whatsapp/connect` — connect wizard (QR → group → business link).
- `/whatsapp/seller/[id]` — channel page (Linked Business, member roles, or dump upload/run);
  `/dashboard` (Categories, Materials & Rates, Confirmed Deals, Documents, Transactions,
  Messages, AI Summary, Export CSV); `/graph2`.
- `/whatsapp/simulate/[id]` — day-by-day replay.
- `/email?entity=` — shipment-grouped email dashboard; `/email/simulate/shipment/[id]`.
- `/settings/prompts` — prompt editor. `/login`.
- Root `/seller`, `/connect`, `/simulate`, `/live` and `/email/connect`, `/*/login`, `/*/live` are
  legacy copies with no inbound links.

**API routes** exist in three copies (`ui/app/api`, `/whatsapp/api`, `/email/api`). Three kinds:
direct MySQL (`ui/lib/db.ts`: channels, parties, cache-groups, actions, prompts, auth),
proxies to the agent (`run`, `replay`, `messages`, `summary`, `documents`, `transactions`,
`graph`, `marketplace/shipment`), proxies to the bot (`bot/groups`, `bot/config`, `bot/start|stop`).

**Auth** (`ui/proxy.ts`): every path except `/login`, `/api/auth`, `/api/gmail/pubsub`,
`/api/marketplace` needs the `wa_auth` cookie (the `auth_users.id`). Password login (bcrypt) or
Google login (new Google users are created with role `user`). Admins see everything and run
the shared bot; non-admins see only their own channels and use their own WhatsApp session.

---

## 13. Operations runbook

Run Python commands from `agent/` with `venv_email/bin/python`.

| Task | How |
|---|---|
| Refresh **stage** parties | `python migrate_channels_parties.py --env stage` |
| Refresh **production** parties | Open the tunnel, then `python migrate_channels_parties.py --env prod`. Tunnel: `ssh -i <STAKEHOLDERS_SSH_KEY> -f -N -L 13306:192.0.2.30:3306 <STAKEHOLDERS_SSH_USER>@198.51.100.10` |
| Re-score shipment suggestions | `python shipment_matcher.py --dry-run` (preview), then without `--dry-run`; `--channel <id>` for one group |
| Apply a migration | Run the `.sql` from `agent/migrations/` against `ai_communication`; on busy DBs set `SET SESSION lock_wait_timeout = 5` first; commit with `git add -f` |
| Renew the Gmail watch | `POST /api/gmail/watch` on the agent (also automatic every 6 days) |
| Fall back to email polling | Uncomment `_gmail_poll_loop` in `email_ingest.start_background_tasks` |
| Manual email fetch | `POST /api/fetch-emails` (body `{"shipment_id": "..."}` optional) |
| Reconnect WhatsApp | UI admin "Restart Bot" on the connect page (wipes `auth_store/`, new QR) |
| Link a group to a business | Connect page or the Linked Business card on the channel page |
| Check suggestions | `SELECT ... recommended_shipment_id, recommendation_confidence FROM marketplace.mp_shipment_ocr_documents WHERE buyer_id = <customer_details.id>` |

---

## 14. Known issues and security notes

**Security**
- `src/index.ts` (tracked in git) contains **hard-coded AWS key literals** — rotate the key and
  remove them (`src/index.js`, which runs, reads env vars).
- The agent (:8000) has no auth, CORS `*`, binds to 0.0.0.0 and is published via ngrok; the bot
  (:3001) has no auth either.
- `wa_auth` is an unsigned UUID cookie; `/api/marketplace/*` and `/api/gmail/pubsub` accept
  unauthenticated requests; Google login has no domain allow-list.
- Secrets have been committed in the past — rotate them; keep `config_<env>.yaml`, `.env_<env>`, keys out of git.

**Ingestion**
- Email: Pub/Sub pushes stopped arriving in late July (subscription / ngrok URL); polling is
  disabled; the Gmail token's expiry is never saved (refreshes on every call); a failed refresh
  can block on a browser consent flow; pushes during a running fetch are dropped.
- WhatsApp: no retry if the agent is down when a message arrives; `media_store/` is never
  cleaned; admin start/stop wipes multi-tenant sessions too; `sender_phone` may be a LID.
- Dump imports: timestamps are IST stored as UTC; system-line filter can drop real messages;
  full-run "resume" re-processes everything.

**AI / data**
- Live classification ignores the channel's entity type (internal/product groups use the
  default prompt live).
- `wa_event_documents.file_size` is empty for S3-uploaded files.
- Gemini rate limit (7 s gap) still applies on Vertex; "quota" errors disable OCR until restart.
- Email documents get no clusters. Clustering by material alone (no vehicle, invoice, e-way bill
  or SH number — e.g. QC reports) joins any same-material documents within 72 h, even different
  loads.
- The `live-summary` POST calls a route the agent doesn't have.

**Shipment suggestion**
- Buyer groups only; party list refresh is manual. A plate one character off (`HP174024` vs
  `HP17P4024`) counts as ~0.89 of a vehicle match, so two real trucks differing by one character
  look alike. A matching quantity alone (0.20) is enough for a weak suggestion, even when the
  documents show a different vehicle.
- We are not notified when someone tags or closes a shipment on the marketplace, so a shipment
  that becomes completed or fully tagged leaves other clusters' suggestions only at their next
  re-score (new document, shipment push, document move, or backfill).
- Required documents for "fully tagged" are fixed in code (`_REQUIRED_TAGS`), not read from a
  marketplace config; only documents tagged through our OCR table count.

---

## 15. Other docs and what is stale

| Doc | Status |
|---|---|
| `docs/README.md` (this file) | **Current master reference** |
| `docs/shipment_suggestion_test_guide.md` | Current — short flow for testers |
| `docs/system-overview.md` | **Stale** (SQLite, `sellers.json`, old auth, old routes). Kept for history |
| `docs/schema.sql` | **Stale** dump (pre-migration 004); use migrations 004–009 on top |
| `README.md` (repo root) | **Stale** (agent only, removed files, junk lines in "UI Logic") |
| `document_storage_reference.txt` | Mostly accurate column reference for `wa_events` / `wa_event_documents` |
| `todo/marketplace_document_sync.md` | Plan is done; cleanup list partly open |
| `CLAUDE.md` | Working rules; its "Project Context" should point here |
