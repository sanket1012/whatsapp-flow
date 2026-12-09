# ReFlow

ReFlow reads the WhatsApp group chats and Gmail threads of a logistics and scrap-trading business and turns them into structured records. For each conversation it does the following:

- **Classifies** every message, for example shipment update, document, or question.
- **Reads documents** such as invoices, weighbridge slips and e-way bills with OCR.
- **Writes a daily summary** and a list of open actions that people can resolve.
- **Links documents to shipments and sales orders** so the paperwork for one transaction ends up in one place.
- **Draws knowledge graphs** of how the events and entities in a conversation connect.

It runs as three services that share one MySQL database and one S3 bucket.

```
 WhatsApp groups ──►  Bot (Node, Baileys)  :3001 ──POST /ingest──►  Agent (Python, FastAPI)  :8000
 Gmail (Pub/Sub push) ───────────────────────────POST /api/gmail/pubsub──►        │
                                                                                  ▼
                              UI (Next.js)  :3000  ◄── proxies ──►   MySQL  +  S3  +  Groq / Gemini
```

| Service | Path | What it does |
|---|---|---|
| **Bot** | `src/` | Connects to WhatsApp with Baileys, forwards each message and attachment to the agent, and exposes a small control API for adding or removing groups. |
| **Agent** | `agent/` | The FastAPI backend. Classifies messages with Groq, runs OCR and the graph builder with Gemini, writes summaries and actions, links documents, and serves the REST API. |
| **UI** | `ui/` | Next.js dashboard for WhatsApp and Email: conversations, summaries, actions, documents, graphs, and admin pages. |

There is no agent framework and no message queue. The agent is a fixed pipeline of single LLM calls (OCR, then classify, then summarise). Services talk over plain HTTP and through the shared database. `docs/SYSTEM_DESIGN.md` explains why and what the trade-offs are.

## Documentation

| Document | Read it for |
|---|---|
| [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) | Full system design: architecture, pipelines, data model, knowledge graphs, processing records and logs, risks, roadmap. Written against the `sanket_dev` branch. |
| `docs/SYSTEM_DESIGN.html` | The same design as a single page with a day/night toggle, plain-language boxes and code snippets. GitHub shows HTML as text, so download it and open it in a browser. |
| [docs/README.md](docs/README.md) | Older system reference: configuration keys, external services, runbook. Parts of it are out of date, and the reconciliation section of the design doc lists which parts. |
| [docs/DEPLOY.md](docs/DEPLOY.md), [docs/DEVOPS_DEPLOYMENT.md](docs/DEVOPS_DEPLOYMENT.md) | Deployment notes. |
| [docs/RELEASE_NOTES.md](docs/RELEASE_NOTES.md) | Release history. |

## Getting started

You need Python 3.12, Node 20 or newer, MySQL 8, an S3 bucket, a Groq API key, and Google credentials for Gemini or Vertex AI.

```bash
# 1. One-time setup: Python venv, Node deps for the bot and UI, config files from the examples
APP_ENV=stage ./setup.sh

# 2. Fill in the two files it created
#    config_stage.yaml   agent and UI settings (database, S3, API keys, OAuth)
#    .env_stage          bot settings

# 3. Create the database tables
./migrate_db.sh

# 4. Start each service in its own terminal
./start_agent.sh      # FastAPI agent on :8000   (DEV=1 for auto-reload)
./start_bot.sh        # WhatsApp bot on :3001    (scan the QR code printed on first start)
./start_ui.sh         # Next.js UI on :3000      (BUILD=1 to force a rebuild)
```

`APP_ENV` is `stage` or `prod`. It selects `config_<env>.yaml`, `.env_<env>` and `config/default_<env>.yaml`. Only the `*.example` templates are committed, so copy them and fill in your own values. The IPs, hostnames and bucket names in them are placeholders.

The bot keeps its WhatsApp session in `auth_store/`. Keep that folder between restarts, and never commit it.

## Repository layout

```
agent/            FastAPI backend
  main.py           API routes, ingest pipeline, summaries, graphs
  summarizer.py     Groq summarisation and action extraction
  document_extractor.py   Gemini OCR and document typing
  link_document.py  Clusters documents into transactions
  shipment_matcher.py, sales_order_matcher.py   Scored matching without an LLM
  marketplace_*.py  Marketplace shipment API and document sync
  mysql_storage.py  Database access
  whatsapp_agent/   WhatsApp classifier and prompts
  email_agent/      Gmail ingestion, watch renewal, email prompts
  migrations/       SQL schema and migrations (000_schema.sql is the base)
src/              WhatsApp bot (Node, Baileys)
ui/               Next.js app (app/, lib/, proxy.ts)
config/           Bot defaults per environment
docker/, Dockerfile, Dockerfile.ui   Container builds
hooks/, .claude/  Developer tooling
tests/            Python and unit tests
```

## Things to know before using it

This is an internal tool, not a hardened product.
- **No authentication on the agent or the bot.** The UI has a login, but the agent API on :8000 and the bot API on :3001 should stay on a private network.
- **The default admin password is `changeme123`.** Change it on first run.
- **CORS is open to every origin.**
- **Lost messages.** There is no queue and no retry, so a message can be lost if the agent is down when the bot sends it.

`docs/SYSTEM_DESIGN.md` section 15 lists these and the rest of the known risks with the code that causes each one.

## Origin of this repository

This is a one-commit snapshot of the `sanket_dev` branch of an internal repository. Its git history is not included. Internal IPs, hostnames, cloud resource names and sample data were replaced with placeholders. Some defaults in the code, such as `your-docs-bucket`, will not work until you set them in your own config.
