"""Loads API keys and DB config from config_<APP_ENV>.yaml (single source of truth)."""
import os
from pathlib import Path
import yaml

# APP_ENV (stage | prod) picks the repo-root config_<env>.yaml and .env_<env>.
APP_ENV: str = os.environ.get("APP_ENV", "stage")
_CONFIG_PATH = Path(__file__).parent.parent / f"config_{APP_ENV}.yaml"

with open(_CONFIG_PATH) as _f:
    _CFG = yaml.safe_load(_f)

GROQ_API_KEY: str = _CFG["GROQ_API_KEY"]
GEMINI_API_KEY: str = _CFG["GEMINI_API_KEY"]

# Gemini via Vertex AI (service account). When VERTEX_CREDENTIALS is set, all
# Gemini calls go through Vertex; otherwise they use GEMINI_API_KEY.
VERTEX_CREDENTIALS: str = _CFG.get("VERTEX_CREDENTIALS", "")
VERTEX_PROJECT:     str = _CFG.get("VERTEX_PROJECT", "")
VERTEX_LOCATION:    str = _CFG.get("VERTEX_LOCATION", "global")

# ── MySQL connection config ───────────────────────────────────────────────────
MYSQL_HOST:     str = _CFG.get("MYSQL_HOST", "localhost")
MYSQL_PORT:     int = int(_CFG.get("MYSQL_PORT", 3306))
MYSQL_USER:     str = _CFG.get("MYSQL_USER", "")
MYSQL_PASSWORD: str = _CFG.get("MYSQL_PASSWORD", "")
MYSQL_DB:       str = _CFG.get("MYSQL_DB", "whatsapp_agent")

# ── S3 storage ───────────────────────────────────────────────────────────────
S3_BUCKET:        str = _CFG.get("S3_BUCKET", "your-docs-bucket")
S3_REGION:        str = _CFG.get("S3_REGION", "ap-south-1")
S3_ACCESS_KEY:    str = _CFG.get("S3_ACCESS_KEY", "")
S3_SECRET_KEY:    str = _CFG.get("S3_SECRET_KEY", "")
S3_PREFIX:        str = _CFG.get("S3_PREFIX", "Marketplace/stage")
S3_PRESIGN_EXPIRY: int = int(_CFG.get("S3_PRESIGN_EXPIRY", 3600))

# ── Compliance audit API ─────────────────────────────────────────────────────
AUDIT_API_URL: str = _CFG.get("AUDIT_API_URL", "")

# ── Marketplace document sync (marketplace.mp_shipment_ocr_documents) ────────
# Empty host disables the sync.
MARKETPLACE_DB_HOST:     str = _CFG.get("MARKETPLACE_DB_HOST", "")
MARKETPLACE_DB_PORT:     int = int(_CFG.get("MARKETPLACE_DB_PORT", 3306))
MARKETPLACE_DB_USER:     str = _CFG.get("MARKETPLACE_DB_USER", "")
MARKETPLACE_DB_PASSWORD: str = _CFG.get("MARKETPLACE_DB_PASSWORD", "")
MARKETPLACE_DB_NAME:     str = _CFG.get("MARKETPLACE_DB_NAME", "marketplace")
# Environment of the marketplace that pushes shipments / reads the documents table
# ("stage" | "prod"): shipment suggestions only use parties synced from it.
MARKETPLACE_ENV:         str = _CFG.get("MARKETPLACE_ENV", "stage")

# ── Marketplace S3: each document is also uploaded to the marketplace's bucket ──
# (its URL becomes file_url in their table, so their attach API needn't upload it).
# Empty bucket disables the copy.
MARKETPLACE_S3_BUCKET:     str = _CFG.get("MARKETPLACE_S3_BUCKET", "")
MARKETPLACE_S3_REGION:     str = _CFG.get("MARKETPLACE_S3_REGION", "ap-south-1")
MARKETPLACE_S3_ACCESS_KEY: str = _CFG.get("MARKETPLACE_S3_ACCESS_KEY", "")
MARKETPLACE_S3_SECRET_KEY: str = _CFG.get("MARKETPLACE_S3_SECRET_KEY", "")
MARKETPLACE_S3_PREFIX:     str = str(_CFG.get("MARKETPLACE_S3_PREFIX", "")).strip("/")

# ── Stakeholders DB (read-only, via SSH tunnel through a bastion) ─────────────
STAKEHOLDERS_SSH_HOST:    str = _CFG.get("STAKEHOLDERS_SSH_HOST", "")
STAKEHOLDERS_SSH_PORT:    int = int(_CFG.get("STAKEHOLDERS_SSH_PORT", 22))
STAKEHOLDERS_SSH_USER:    str = _CFG.get("STAKEHOLDERS_SSH_USER", "")
STAKEHOLDERS_SSH_KEY:     str = _CFG.get("STAKEHOLDERS_SSH_KEY", "")
STAKEHOLDERS_DB_HOST:     str = _CFG.get("STAKEHOLDERS_DB_HOST", "")
STAKEHOLDERS_DB_PORT:     int = int(_CFG.get("STAKEHOLDERS_DB_PORT", 3306))
STAKEHOLDERS_DB_USER:     str = _CFG.get("STAKEHOLDERS_DB_USER", "")
STAKEHOLDERS_DB_PASSWORD: str = _CFG.get("STAKEHOLDERS_DB_PASSWORD", "")
STAKEHOLDERS_DB_NAME:     str = _CFG.get("STAKEHOLDERS_DB_NAME", "stakeholders")

# Stage stakeholders DB (read-only, direct connection).
STAKEHOLDERS_STAGE_DB_HOST:     str = _CFG.get("STAKEHOLDERS_STAGE_DB_HOST", "")
STAKEHOLDERS_STAGE_DB_PORT:     int = int(_CFG.get("STAKEHOLDERS_STAGE_DB_PORT", 3306))
STAKEHOLDERS_STAGE_DB_USER:     str = _CFG.get("STAKEHOLDERS_STAGE_DB_USER", "")
STAKEHOLDERS_STAGE_DB_PASSWORD: str = _CFG.get("STAKEHOLDERS_STAGE_DB_PASSWORD", "")
STAKEHOLDERS_STAGE_DB_NAME:     str = _CFG.get("STAKEHOLDERS_STAGE_DB_NAME", "stakeholders")

# ── Email / Gmail settings ────────────────────────────────────────────────────
# EMAIL_ENTITY_SLUG is optional. If not set, email_ingest resolves email entity
# types at runtime by querying entity_types WHERE slug LIKE '%email%'.
_raw_email_slugs = _CFG.get("EMAIL_ENTITY_SLUG", None)
EMAIL_ENTITY_SLUGS: list[str] = (
    [s.strip() for s in _raw_email_slugs.split(",") if s.strip()]
    if isinstance(_raw_email_slugs, str)
    else list(_raw_email_slugs) if _raw_email_slugs else []
)
EMAIL_ENTITY_SLUG: str = EMAIL_ENTITY_SLUGS[0] if EMAIL_ENTITY_SLUGS else ""
GMAIL_POLL_INTERVAL: int = int(_CFG.get("GMAIL_POLL_INTERVAL", 300))
# Gmail full-text query — searches subject AND body for SH ID prefixes (SH0–SH9 and SH-).
# Override in the config file with EMAIL_SH_QUERY if needed.
EMAIL_SH_QUERY:      str = _CFG.get(
    "EMAIL_SH_QUERY",
    "SH0 OR SH1 OR SH2 OR SH3 OR SH4 OR SH5 OR SH6 OR SH7 OR SH8 OR SH9 OR SH-",
)
GMAIL_PUBSUB_TOPIC:  str = _CFG.get("GMAIL_PUBSUB_TOPIC", "")

# ── Processing performance ────────────────────────────────────────────────────
MESSAGE_BATCH_SIZE:    int = int(_CFG.get("MESSAGE_BATCH_SIZE", 50))
OCR_CONCURRENCY:       int = int(_CFG.get("OCR_CONCURRENCY", 10))
CLASSIFY_CONCURRENCY:  int = int(_CFG.get("CLASSIFY_CONCURRENCY", 20))

# ── Feature flags ─────────────────────────────────────────────────────────────
# Set ENABLE_DOCUMENT_EXTRACTOR: false in the config file to skip Gemini OCR entirely.
ENABLE_DOCUMENT_EXTRACTOR: bool = str(_CFG.get("ENABLE_DOCUMENT_EXTRACTOR", "true")).lower() not in ("false", "0", "no")
