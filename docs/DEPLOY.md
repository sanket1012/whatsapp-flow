# ReFlow — production deploy

Three processes, each with its own start script. After setup they can be brought up in parallel.

**`APP_ENV=prod` must be set for every command below** (setup, migrate, start). It picks
`config_prod.yaml`, `.env_prod` and `config/default_prod.yaml`; without it the scripts use the
stage files. Branches: `stage` deploys with `APP_ENV=stage`, `production` with `APP_ENV=prod`.

| Service | Script | Port | Check |
|---|---|---|---|
| Agent (API + Gmail poller) | `./start_agent.sh` | 8000 | `curl localhost:8000/health` → 200 |
| UI (Next.js) | `./start_ui.sh` | 3000 | open `http://<host>:3000` |
| WhatsApp bot (Baileys) | `./start_bot.sh` | 3001 (local control API) | log shows the connection |

**Server needs:** Python 3.12, Node 20+ (tested 22), npm, `mysql` client, `lsof`. MySQL 8.4 for the database.

## 1. Code and dependencies
```bash
git clone -b production <repo> reflow && cd reflow
export APP_ENV=prod
./setup.sh            # agent/venv + pip, npm ci (bot, UI), creates config_prod.yaml / .env_prod
```

## 2. Config and secret files (never commit them)
| File | From | Notes |
|---|---|---|
| `config_prod.yaml` | `config_prod.example.yaml` | Agent + UI. Every `REQUIRED` value, including the marketplace team's `MARKETPLACE_S3_*` key (documents are also copied to their `your-marketplace-bucket` bucket). Already set: `MARKETPLACE_ENV: prod`, `S3_PREFIX: Marketplace/production` (the S3 key must be allowed to write there), `MARKETPLACE_S3_PREFIX: production/marketplace-documents` |
| `.env_prod` | `.env_prod.example` | Bot + agent + UI. Set a real `AUTH_PASSWORD` before the first start (it becomes the admin login) |
| Vertex service-account JSON | team | Path in `VERTEX_CREDENTIALS` |
| `agent/email_agent/credentials.json`, `token.json` | team | Gmail OAuth for the email poller |

## 3. Database (new, empty)
- Any server time zone: the agent and UI set their session time zone to IST (+05:30), as on stage.
- The DB user needs on its database: SELECT, INSERT, **DELETE**, UPDATE, CREATE, ALTER, REFERENCES.
- Run `./migrate_db.sh`. It creates all tables (`agent/migrations/000_schema.sql`, which already
  includes migrations 004–010) and loads the reference rows (`000_seed.sql`). It refuses a
  non-empty database. An existing database applies the newer numbered files by hand
  (`010_marketplace_file_url.sql`).
- Marketplace production DB (separate grant): SELECT/INSERT/UPDATE on
  `marketplace.mp_shipment_ocr_documents`, SELECT on `marketplace.mp_shipment`. Apply
  `agent/migrations/011_mp_recommended_shipment_json.sql` there once: `recommended_shipment_id`
  becomes a JSON list of shipment IDs.

## 4. Start
Run the three scripts under your supervisor (systemd / pm2 / supervisord) with `APP_ENV=prod` in
their environment. They `exec` the real process, so the supervisor tracks it directly.
- **Bot, first start:** scan the QR code from its log with the production WhatsApp number. The
  session lives in `auth_store/`. Keep that folder across restarts and deploys.
- If the bot is down, restart its service. Don't use "Start bot" in the UI: it clears
  `auth_store/` and needs a new QR scan.

## 5. After the first start
1. Load production businesses. `STAKEHOLDERS_DB_*` points at 192.0.2.40, which the server reaches
   directly; re-run it to pick up new stakeholders:
   ```bash
   APP_ENV=prod agent/venv/bin/python agent/migrate_channels_parties.py --env prod --tunnel-port 0
   ```
   Keep `--tunnel-port 0`: without it the script expects an SSH tunnel on 127.0.0.1:13306.
   Stage businesses (192.0.2.20) are not reachable from AWS; they are copied in from the office
   network with the same sync (source `stakeholders_stage`).
2. Connect WhatsApp groups from the UI **Connect** page. Production starts with no groups.
3. Expose the UI at `APP_ORIGIN`. The marketplace pushes shipments to the agent at
   `POST /api/marketplace/shipment` (port 8000), so expose that to the marketplace too.

## Updating
```bash
git pull
agent/venv/bin/pip install -r agent/requirements.txt
npm ci && (cd ui && npm ci)
# restart the agent and the bot; rebuild + restart the UI:
APP_ENV=prod BUILD=1 ./start_ui.sh
```

## Keep on disk (gitignored)
`auth_store/` (WhatsApp session), `media_store/` (the agent deletes files older than 5 days),
`message_cache/`, `logs/`, plus the files in §2.
