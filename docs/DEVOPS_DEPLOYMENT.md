# ReFlow — Deployment Reference for Automation

This document covers how ReFlow is built, configured and run, so the deployment can be
containerized and automated (Jenkins). It describes the system as deployed on 2026-10-28.

- **Repository:** `git.example.com/your-org/reflow`
- **Branches:** **`production`** deploys production (`APP_ENV=prod`); **`stage`** deploys stage
  (`APP_ENV=stage`). Both carry the same code; `APP_ENV` picks the files (§4.0).
- **Manual runbook:** `docs/DEPLOY.md`
- **Config templates:** `config_prod.example.yaml`, `.env_prod.example` and the `_stage` equivalents

---

## 1. What runs

Three long-running processes, all built from the same repository.

| Service | Code | Runtime | Start command (cwd) | Port | Health check |
|---|---|---|---|---|---|
| **Agent**: API, AI processing, Gmail poller | `agent/` | Python 3.12 | `python -m uvicorn main:app --host 0.0.0.0 --port 8000` (cwd `agent/`) | 8000 | `GET /health` → 200 |
| **UI**: web app | `ui/` | Node 22, Next.js 16.2.4 | `node_modules/.bin/next start --port 3000` (cwd `ui/`) | 3000 | `GET /login` → 200 (`/` → 307 to login) |
| **Bot**: WhatsApp client (Baileys) | `src/` | Node 22 | `node src/index.js` (cwd = repo root) | 3001 (internal control API) | `GET /status` on 3001 |

- Email is not a separate service. The Gmail poller and the email routes run inside the agent.
- The start scripts in the repo root (`start_agent.sh`, `start_ui.sh`, `start_bot.sh`) wrap the same
  commands for VMs and refuse to run when the environment's files (§4.0) are missing. In
  containers, call the commands above directly, with `APP_ENV` set.
- Don't use `ecosystem.config.cjs` (pm2). It points to `dist/index.js`, which doesn't exist.

### Domains (being mapped by DevOps)

| Domain | Target | Used by |
|---|---|---|
| `app.example.com` | UI :3000 | Users (browser). Must equal `APP_ORIGIN` |
| `api.example.com` | Agent :8000 | Marketplace → `POST /api/marketplace/shipment`; Gmail Pub/Sub push → `POST /api/gmail/pubsub` (when enabled) |
| — | Bot :3001 | **Internal only.** Never expose |

---

## 2. Coupling constraints (read before designing containers)

The three processes are more tightly coupled than plain HTTP services. These constraints come
from the current code:

1. **The UI calls the bot at a hardcoded `http://localhost:3001`** (13 files under `ui/app/**/api/`).
   The UI and the bot must share a network namespace: the same Kubernetes Pod, or
   `network_mode: "service:bot"` in Compose. *Follow-up option: replace this with a `BOT_URL`
   environment variable (code change).*
2. **The UI reads and writes the bot's files through `../`** (relative to its cwd `ui/`):
   `auth_store/`, `config/default_<env>.yaml`, `message_cache/`, and `sellers/` (chat-export uploads).
   The UI container needs the same volumes, mounted at the same layout (`/app/ui` as cwd, with
   `/app/auth_store` etc.).
3. **The bot passes media to the agent as a file path.** It writes to `<root>/media_store/<file>`
   and posts that path to `POST /ingest`. The agent opens the file, uploads it to S3, then deletes
   it. If the path doesn't exist, the agent falls back to `<its root>/media_store/<filename>`, so
   mount the **same volume at `<root>/media_store`** in both containers.
4. **The admin "Start bot" action in the UI**, if nothing answers on :3001, kills any bot process,
   deletes `auth_store/` and starts `node src/index.js` as a child of the UI (inside the UI's
   container). In a container setup the bot is its own service, so this action must not be used:
   it wipes the WhatsApp session.
5. **Other connections are configurable:** bot → agent and UI → agent through `AGENT_URL`, and
   the UI and agent reach MySQL through `config_<env>.yaml`.

**Recommended layout:** build **one image** containing the whole repository at `/app`, and run the
three processes as three containers from that image. Put them in **one Pod** (or one Compose
project with a shared network namespace) with shared volumes. This satisfies every constraint
above without code changes, and `AGENT_URL` can stay `http://localhost:8000`.

### Scaling and deploy strategy
- **Exactly one replica of each service.**
  - **Bot:** one WhatsApp session. Two bots on the same `auth_store/` conflict.
  - **Agent:** the Gmail poller, background tasks, per-cluster locks and replay state live in
    memory. Two replicas would process the same email and events twice.
  - **UI:** shares the bot's files (see constraint 2).
- **Recreate, not rolling:** stop the old set, then start the new one. Never run two bots at once.
- **Graceful stop:** the bot handles SIGTERM/SIGINT and needs about 10 s to close the WhatsApp
  socket. Uvicorn and Next.js handle SIGTERM.

---

## 3. Build

| Part | Command | Output / size | Notes |
|---|---|---|---|
| Agent deps | `python3.12 -m venv agent/venv && agent/venv/bin/pip install -r agent/requirements.txt` | ~204 MB | 18 direct deps, pinned. Wheels exist for x86_64 and aarch64; no system packages needed |
| Bot deps | `npm ci` (repo root) | ~400 MB `node_modules` | Uses `package-lock.json` |
| UI deps + build | `cd ui && npm ci && npm run build` | ~510 MB `node_modules`, ~32 MB `.next` | ~20–35 s; **peak ~0.8 GB RAM** (measured on the 2-vCPU server) |

- **The build needs no secrets and no database.** It passed with empty config templates.
- **`NEXT_PUBLIC_API_URL` is inlined at build time** (Next.js rule). Set it during the image build,
  as an environment variable or through `.env_<APP_ENV>` (`ui/next.config.mjs` loads that file when
  it exists). The UI uses it only server-side, so `http://localhost:8000` is correct for the Pod layout.
- **The type check is skipped in `next build`** (`ui/next.config.mjs`: `typescript.ignoreBuildErrors`).
  There are 13 known type errors, all cosmetic.
- **Architecture:** the current server is **aarch64 (Graviton)**. Build `linux/arm64` (or
  multi-arch) images if it stays on Graviton.
- **`.dockerignore` must exclude:**
  - `node_modules/` and `ui/node_modules/`: committed to git in the past, with x86 binaries.
    Always `npm ci`.
  - `ui/.next/` and `agent/venv*/`
  - Runtime state: `auth_store/`, `media_store/`, `message_cache/`, `sellers/`
  - Secrets: `config_*.yaml` (keep `*.example.yaml`), `.env*` (keep `*.example`), `secrets/`, `stakeholders_bastion_key`,
    `agent/email_agent/credentials.json`, `agent/email_agent/token.json`
  - Dev-only or private: `whatsapp_export/` (a real chat export), `.claude/`, `hooks/`, `tests/`, `todo/`
- **CI import smoke test:** `cd agent && python -c "import main"` needs a `config_<APP_ENV>.yaml` whose
  `GROQ_API_KEY` and `GEMINI_API_KEY` are **non-empty**, because the Groq client is created at
  import. Dummy values are enough.

---

## 4. Configuration

Three sources. The templates list every key with the environment's defaults; `*` marks a secret.

### 4.0 `APP_ENV` picks the files
Set `APP_ENV` in the environment of all three processes (and of the UI build). Default: `stage`.

| File (repo root) | `APP_ENV=stage` | `APP_ENV=prod` | Template | In git |
|---|---|---|---|---|
| App config | `config_stage.yaml` | `config_prod.yaml` | `config_<env>.example.yaml` | No (secrets) |
| Environment | `.env_stage` | `.env_prod` | `.env_<env>.example` | No (secrets) |
| Bot groups | `config/default_stage.yaml` | `config/default_prod.yaml` | — | Yes (seed; runtime state, §5) |

A missing config file stops the agent at start. A missing `.env_<env>` is skipped, so plain
environment variables work too.

### 4.1 `config_<env>.yaml` (repo root): agent and UI
Read by `agent/config.py` (`<root>/config_<env>.yaml`) and by the UI (`<ui cwd>/../config_<env>.yaml`).
Mount it as a file at **`/app/config_prod.yaml`** (production).

| Group | Keys |
|---|---|
| AI | `GROQ_API_KEY`*, `GEMINI_API_KEY`*, `VERTEX_CREDENTIALS` (path to the service-account JSON), `VERTEX_PROJECT`, `VERTEX_LOCATION` |
| App DB | `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`*, `MYSQL_DB` |
| S3 | `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY`*, `S3_SECRET_KEY`*, `S3_PREFIX`, `S3_PRESIGN_EXPIRY` |
| Marketplace | `MARKETPLACE_ENV` (`prod`), `MARKETPLACE_DB_HOST`, `_PORT`, `_USER`, `_PASSWORD`*, `_NAME` |
| Marketplace S3 | `MARKETPLACE_S3_BUCKET` (`your-marketplace-bucket`), `_REGION` (`ap-south-1`), `_ACCESS_KEY`*, `_SECRET_KEY`*, `_PREFIX` (`production/marketplace-documents`; stage: `staging/marketplace-documents`). Key from the marketplace team. Empty bucket turns the copy off |
| Stakeholders | `STAKEHOLDERS_DB_HOST`, `_PORT`, `_USER`, `_PASSWORD`*, `_NAME`: the same server and user as `MYSQL_*`, connected directly (no SSH tunnel, no bastion key). `STAKEHOLDERS_STAGE_*` isn't used in production |
| UI / sign-in | `APP_ORIGIN` (`https://app.example.com`), `GOOGLE_OAUTH_CLIENT_ID`*, `GOOGLE_OAUTH_CLIENT_SECRET`*, `GOOGLE_OAUTH_PROJECT_ID`, `GOOGLE_OAUTH_JS_ORIGINS` |
| Email | `EMAIL_ENTITY_SLUG`, `GMAIL_POLL_INTERVAL`, `EMAIL_SH_QUERY`, `GMAIL_PUBSUB_TOPIC` |
| Processing | `MESSAGE_BATCH_SIZE`, `OCR_CONCURRENCY`, `CLASSIFY_CONCURRENCY`, `ENABLE_DOCUMENT_EXTRACTOR` |
| Optional | `AUDIT_API_URL` |

**Production `S3_PREFIX` is `Marketplace/production`** (stage: `Marketplace/stage`). The S3 key
must be allowed to write there. The key used so far belongs to the IAM user
`your-s3-stage-user`, which may only write under `Marketplace/stage` (`Marketplace/prod` failed
with AccessDenied), so production needs its own key or an updated policy.

**Marketplace bucket copy.** Documents that go to the marketplace table (seller and buyer groups,
shipment emails) are uploaded to `your-docs-bucket` and, in parallel, to the marketplace's `your-marketplace-bucket` bucket
under `MARKETPLACE_S3_PREFIX/<message id>/<file name>`. Other groups are not copied. The `your-marketplace-bucket`
URL becomes `file_url` in `marketplace.mp_shipment_ocr_documents`, so the marketplace attach API
doesn't upload the file again. If that copy fails, `file_url` keeps the `your-docs-bucket` URL.

### 4.2 `.env_<env>` (repo root): bot, agent and UI
The bot loads it from its cwd (`src/env.js`), the agent loads `<root>/.env_<env>`, and the UI loads
`<root>/.env_<env>` from `ui/next.config.mjs`. Variables already set in the environment win, so in
containers plain environment variables work too.

`AUTH_USERNAME`, `AUTH_PASSWORD`*, `AGENT_URL`, `NEXT_PUBLIC_API_URL`, `S3_BUCKET`, `S3_REGION`, `S3_PREFIX`,
`S3_ACCESS_KEY`*, `S3_SECRET_KEY`*, `GEMINI_API_KEY`*, and optionally `LOG_LEVEL`,
`TRIGGER_PREFIX`, `SLACK_WEBHOOK_URL`, `GROQ_CLASSIFY_MODEL`.

`AUTH_USERNAME` / `AUTH_PASSWORD` only create the first admin user, and only when `auth_users` is
empty. Production has already done this, so changing the variable later doesn't change the stored
password.

### 4.3 UI environment
From `.env_<env>` (§4.2): `AGENT_URL`, `NEXT_PUBLIC_API_URL` (**build time**), `AUTH_USERNAME`,
`AUTH_PASSWORD`*. There is no separate `ui/.env.local` any more.

### 4.4 Secret files
| File | Where the app expects it |
|---|---|
| Vertex AI service-account JSON | Any path; set `VERTEX_CREDENTIALS` to the **in-container** path |
| Gmail OAuth client | `agent/email_agent/credentials.json` (fixed path) |
| Gmail OAuth token | `agent/email_agent/token.json` (fixed path). **The agent rewrites it on refresh** (temp file + rename) |

`agent/email_agent/` also contains the email **code**, so:
- **Don't mount a volume over the folder.** It would hide the code.
- **Don't bind-mount `token.json` as a single file.** The rename on refresh fails on a mounted file.

Instead, mount both Gmail files from a secret into another path (e.g. `/run/secrets/gmail/`), and
have the container entrypoint **copy them into `agent/email_agent/`** at start. Refreshed tokens
then live in the container layer, and the original refresh token is re-copied on every deploy.
*Follow-up option: make the token path configurable (code change).*

---

## 5. Persistent state (volumes)

Paths are relative to the repo root (`/app`).

| Path | Written by | Read by | Keep across deploys? |
|---|---|---|---|
| `auth_store/` | Bot | Bot (the UI deletes it on admin start/stop) | **Yes, critical.** It's the WhatsApp session; losing it means scanning a QR code again |
| `config/default_<env>.yaml` | Bot (`POST /config`), UI (`/api/sellers`) | Bot | **Yes.** It holds the connected WhatsApp groups. Seed it from the repo copy on first run only (`default_prod.yaml` in the image has no groups) |
| `media_store/` | Bot | Agent (uploads to S3, then deletes) | Shared by bot and agent. The agent deletes files older than 5 days (at start, then every 6 hours) |
| `message_cache/` | Bot | Bot, UI (deletes per group) | Yes (recommended) |
| `sellers/` | UI (chat-export uploads) | Agent | Shared by UI and agent |
| `agent/email_agent/token.json` | Agent | Agent | Copied in from a secret at start (see §4.4) |

Logs go to stdout and stderr; nothing else needs a volume.

**Bot first start:** the bot prints a QR code to its log. Someone scans it with the production
WhatsApp number once; after that the session lives in `auth_store/`.

---

## 6. Database

| Item | Value |
|---|---|
| Server | MySQL 8.4 at `192.0.2.40:3306` (server time zone UTC) |
| App database | `ai_communication` (user `aicomm_app`) |
| Also used | `marketplace` (marketplace tables), `stakeholders` (business master data) |

**Grants for `aicomm_app`:**

| Object | Privileges | Why |
|---|---|---|
| `ai_communication.*` | SELECT, INSERT, UPDATE, **DELETE**, CREATE, REFERENCES, ALTER | App data. DELETE is required: linking businesses and saving message documents fail without it |
| `marketplace.mp_shipment_ocr_documents` | SELECT, INSERT, UPDATE, CREATE, REFERENCES, ALTER | Processed documents and shipment recommendations sent to the marketplace |
| `marketplace.mp_shipment` | SELECT, SHOW VIEW | Shipment status (completed and cancelled shipments are skipped) |
| `stakeholders.customer_details`, `stakeholders.vendor_details` | SELECT, SHOW VIEW | Business list for linking groups |

- **Time zone:** the agent and UI set their session time zone to IST (`+05:30`) themselves, so
  the server and containers can stay in UTC.
- **Fresh database:** `./migrate_db.sh` loads `agent/migrations/000_schema.sql` (25 tables) and
  `000_seed.sql` (reference rows). It refuses a non-empty database. Production has already done this.
- **Future schema changes** arrive as numbered files in `agent/migrations/` (next is `012_*.sql`).
  - There is **no migration tracker**, so each file must be applied once per environment.
  - **Pending for production** (stage done):
    - `010_marketplace_file_url.sql` on `ai_communication`.
    - `011_mp_recommended_shipment_json.sql` on `marketplace`: `recommended_shipment_id` becomes a
      JSON list of shipment IDs (several when shipments are tied). The marketplace backend must read
      it as a list. If the table is still to be created there, create it with that column as `JSON`.
    - Apply both before starting the new agent.
    Suggested: a manual-approval stage in Jenkins, or adopting a tool such as Flyway.
  - `*.sql` is gitignored, so these files are committed with `git add -f`.
- **Business list refresh (candidate scheduled job):** new stakeholders don't appear in the app
  until this runs:
  ```bash
  cd /app/agent && APP_ENV=prod venv/bin/python migrate_channels_parties.py --env prod --tunnel-port 0
  ```
  It's idempotent; daily is reasonable. Both flags are required: `--tunnel-port 0` connects
  directly (the default expects an SSH tunnel on 127.0.0.1:13306), and `APP_ENV=prod` makes it
  read `config_prod.yaml`.
  Stage businesses are a one-time copy, because the stage DB (192.0.2.20) isn't reachable from AWS.

---

## 7. Network

**Inbound:** see §1 (domains). Only 3000 and 8000 are exposed; 3001 stays internal.

**Outbound** (for an egress allowlist):

| Destination | Used by | For |
|---|---|---|
| `192.0.2.40:3306` | Agent, UI | MySQL (all three databases) |
| AWS S3 `your-docs-bucket`, ap-south-1 | Agent, bot | Document storage |
| AWS S3 `your-marketplace-bucket`, ap-south-1 | Agent | Copy of each document for the marketplace |
| `api.groq.com` | Agent | Message classification |
| Google APIs: Vertex AI (`aiplatform.googleapis.com`), OAuth, Gmail | Agent, UI | OCR and summaries, sign-in, email |
| WhatsApp Web servers (`*.whatsapp.net`, `web.whatsapp.com`, port 443) | Bot | WhatsApp connection |
| npm registry, PyPI | Build only | Dependencies |

---

## 8. Resources

| Service | Memory | Source |
|---|---|---|
| Agent | ~250 MB steady; short spikes while reading large PDFs or images | Measured on stage; spikes estimated |
| Bot | ~435 MB after 71 days of uptime | Measured on stage |
| UI (`next start`) | Small (a few hundred MB) | Not measured on its own in production |
| All three, just started | ~0.6 GB total | Measured on the production server |
| UI build | ~0.8 GB peak | Measured on the production server |

**Suggested container limits:** agent 1 GB, bot 768 MB, UI 512 MB, and **2 GB for the build agent**.
The current host is 2 vCPU / 3.7 GB RAM, with 4 GB swap added for the build.

---

## 9. Suggested Jenkins pipeline

1. **Checkout** branch `production` (or `stage` for the stage job).
2. **Build the image**: the deps and UI build from §3, with `APP_ENV` and `NEXT_PUBLIC_API_URL`
   passed at build time and the `.dockerignore` from §3.
3. **Smoke test** inside the image: import the agent with a dummy `config_<APP_ENV>.yaml` (§3).
4. **Push** the image to the registry (ECR), tagged with the commit SHA.
5. **Migrations gate:** if `agent/migrations/` gained new files, pause for manual approval and
   apply them (§6).
6. **Deploy with Recreate:**
   - Stop the old Pod.
   - Start the new one with the same volumes (§5) and secrets (§4): agent, then UI, then bot.
   - Wait until all three pass their health checks (§1).
7. **Rollback:** redeploy the previous image tag. The volumes and database are unchanged by a
   deploy, unless a migration ran.

### Reference sketch (untested starting point)

```yaml
# docker-compose.yml: one image, three processes, shared network namespace and volumes
services:
  bot:
    image: reflow:${TAG}
    working_dir: /app
    command: ["node", "src/index.js"]
    environment: [APP_ENV=prod]              # §4.0
    env_file: .env_prod                      # §4.2
    ports: ["3000:3000", "8000:8000"]        # published here: UI and agent share this namespace
    volumes: &state
      - auth_store:/app/auth_store
      - bot_config:/app/config               # seed default_prod.yaml on first run
      - media_store:/app/media_store
      - message_cache:/app/message_cache
      - sellers:/app/sellers
      - ./config_prod.yaml:/app/config_prod.yaml:ro
    stop_grace_period: 15s
  agent:
    image: reflow:${TAG}
    network_mode: "service:bot"
    working_dir: /app/agent
    # copy the Gmail files into place (§4.4), then start the agent
    command: ["sh", "-c", "cp /run/secrets/gmail/*.json email_agent/ && exec venv/bin/python -m uvicorn main:app --host 0.0.0.0 --port 8000"]
    environment: [APP_ENV=prod]
    env_file: .env_prod
    volumes:
      - *state
      - ./gmail:/run/secrets/gmail:ro          # credentials.json + token.json
      - ./vertex-sa.json:/run/secrets/vertex-sa.json:ro   # VERTEX_CREDENTIALS=/run/secrets/vertex-sa.json
  ui:
    image: reflow:${TAG}
    network_mode: "service:bot"
    working_dir: /app/ui
    command: ["node_modules/.bin/next", "start", "--port", "3000"]
    environment: [APP_ENV=prod]
    env_file: .env_prod
    volumes: *state
volumes: {auth_store: {}, bot_config: {}, media_store: {}, message_cache: {}, sellers: {}}
```

The YAML anchors (`&state` / `*state`) are illustrative; merge the lists properly in the real
file. On Kubernetes, the equivalent is one Pod with three containers, the same volume mounts,
`replicas: 1` and `strategy: Recreate`.

---

## 10. Current deployment (starting point)

| Item | Value |
|---|---|
| Host | EC2 `198.51.100.20` (private `192.0.2.50`), Amazon Linux 2023, **aarch64**, 2 vCPU, 3.7 GB RAM + 4 GB swap, 75 GB disk |
| App directory | `/home/ec2-user/reflow` (copied from the `production` branch; version in `DEPLOYED_VERSION`). It predates the `APP_ENV` file names and still uses `config.yml`, `.env` and `ui/.env.local` |
| Processes | Started with `nohup` (logs in `~/reflow/logs/`). systemd units `reflow-agent`, `reflow-ui` and `reflow-bot` are installed but disabled |
| Secret files | `~/reflow/secrets/` (Vertex JSON), `~/reflow/agent/email_agent/` (Gmail) |

---

## 11. Known issues and open items

| Item | Impact | Owner |
|---|---|---|
| `marketplace.mp_shipment_ocr_documents` doesn't exist in the production marketplace DB | Document sync and shipment recommendations can't write | Marketplace team (or confirm that we create it from the stage definition) |
| Google OAuth: register `https://app.example.com/api/auth/google/callback` and `/api/gmail/callback` | Google sign-in and Gmail connect fail; username/password login works | GCP OAuth client owner |
| Email ingestion is off (`GMAIL_PUBSUB_TOPIC` not set). It also shares the stage Gmail account and token | No email processing in production yet | Product decision |
| The S3 key used so far is stage-scoped (`Marketplace/stage` only); production now uses `Marketplace/production` | Uploads fail with AccessDenied until the production key may write under `Marketplace/production`. The current EC2 still writes under `Marketplace/stage` | AWS / IAM |
| Old AWS key literals remain in git history | Rotate the keys | AWS / IAM |
| `npm audit`: bot 23 findings (4 critical), UI 10 (1 critical) | Dependency risk | Dev |
| 13 TypeScript type errors (build type check skipped) | None at runtime | Dev |
| UI → bot `localhost:3001` hardcoded | Forces a shared network namespace | Dev (optional `BOT_URL` env var) |
