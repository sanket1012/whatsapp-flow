# WhatsApp Agent

A multi-seller WhatsApp and Email agent built with FastAPI. It ingests messages, classifies them, performs OCR on documents, and generates summaries — all stored in a MySQL database.

## Project Structure

```
merged/
├── agent/
│   ├── main.py               # FastAPI server entry point
│   ├── classifier.py         # Message classification
│   ├── document_extractor.py # OCR via Gemini
│   ├── summarizer.py         # Summary generation
│   ├── models.py             # Database models
│   ├── storage.py            # S3 storage helpers
│   ├── mysql_storage.py      # MySQL storage layer
│   ├── config.py             # Config loader
│   ├── prompts.yml           # LLM prompts
│   ├── whatsapp_agent/       # WhatsApp-specific logic
│   └── email_agent/          # Gmail/email ingestion
├── ui/                       # Frontend
├── sellers/                  # Seller configurations
├── config_<env>.yaml         # App configuration, env = APP_ENV (stage | prod; see below)
└── requirements.txt          # Python dependencies
```

## Setup

### 1. Prerequisites

- Python 3.10+
- MySQL running locally
- AWS S3 bucket for document storage
- Gemini API key (for OCR)
- Groq API key (for classification)

### 2. Install Dependencies

```bash
pip install -r agent/requirements.txt
```

### 3. Configure

Copy `config_stage.example.yaml` to `config_stage.yaml` (or `config_prod.*` with `APP_ENV=prod`)
and `.env_stage.example` to `.env_stage`, then fill in your credentials:

```yaml
GEMINI_API_KEY: "your-gemini-api-key"
GROQ_API_KEY: "your-groq-api-key"

MYSQL_HOST: "localhost"
MYSQL_PORT: 3306
MYSQL_USER: "root"
MYSQL_PASSWORD: "your-password"
MYSQL_DB: "whatsapp_agent"

S3_BUCKET: "your-bucket"
S3_REGION: "ap-south-1"
S3_ACCESS_KEY: "your-access-key"
S3_SECRET_KEY: "your-secret-key"
```

### 4. Run the Server

```bash
cd agent
uvicorn main:app --reload --port 8000
```

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/ingest` | Ingest a WhatsApp message |
| GET | `/api/replay/days?seller=X` | List chat dates for a seller |
| POST | `/api/replay/day` | Process one day of messages |
| GET | `/api/replay/status?seller=X` | Check replay status |
| GET | `/api/messages?seller=X&date=Y` | Fetch messages |
| GET | `/api/summary?seller=X&date=Y` | Fetch summary |
| GET | `/api/documents?seller=X&date=Y` | Fetch documents |
| GET | `/api/actions?seller=X&date=Y` | Fetch actions |
| POST | `/api/actions` | Create an action |
| PATCH | `/api/actions/{id}/resolve?seller=X` | Resolve an action |
| GET | `/health` | Health check |

## Tech Stack

- **FastAPI** — API framework
- **MySQL** — Primary database
- **Gemini** — OCR and document extraction
- **Groq / LangChain** — Message classification
- **AWS S3** — Document storage
- **Gmail API** — Email ingestion


### UI Logic
- Testing by
- testtttt
- UI files are different for Whatsapp and email
- Test line - abcd
- Sellers are configured via the MySQL `sellers` table
- Replay mode allows reprocessing historical chat data by date
- The dashboard (`/email`) groups messages by shipment ID and polls every 10 seconds for updates via `/email/api/cache-groups`
- Each shipment group links to a simulate view (`/email/simulate/shipment/[shipmentId]`) showing messages, documents, summary bullets, and pending actions in a 3-panel layout
- Summary bullets and action cards are color-coded by type using lookup maps (`BULLET_COLOR`, `ACTION_COLOR`, `ACTION_BG`) defined at the top of each simulate page
- The entities page (`/email/entities`) acts as a landing selector — shipment-type entities show a distinct shipment count sourced from `wa_events.metadata.shipment_ids`, while other entities show a contact count
- Category tags on messages use `CATEGORY_COLOR` maps covering all classifier outputs for both the email and WhatsApp agents, ensuring every classification has a distinct visual identity
- abcdef
- testtttttvsgwcvwhcvw
- tpppppp
- PDF attachments are previewed inline via an `<iframe>` in the simulate view; mimetype is always resolved from file extension at read time to handle Gmail's incorrect `image/gif` reporting for PDFs
- The WhatsApp simulate page (`/whatsapp/simulate/[sellerId]`) mirrors the email simulate layout, with marketplace-internal category types (`AUCTION_LISTING`, `INTERNAL_COORDINATION`, etc.) carrying distinct Tailwind color schemes separate from shipment categories
- Force-regenerate (`force: true`) wipes existing summary and open actions for a shipment before rerunning the LLM, ensuring stale or duplicate entries are never carried forward
