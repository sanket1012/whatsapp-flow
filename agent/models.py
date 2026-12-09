from pydantic import BaseModel, Field
from typing import Optional
from datetime import datetime


class AttachmentIn(BaseModel):
    filename: str
    local_path: Optional[str] = None
    mimetype: str
    caption: str = ""


class MessageIn(BaseModel):
    """Raw event received from Baileys listener or replay.py."""
    message_id: str
    timestamp: str
    group_id: str
    seller_id: Optional[int] = None    # set by replay.py / server-side replay; None = resolve from group_id
    sender: str
    sender_phone: str = ""
    text: str = ""
    message_type: str = "conversation"
    attachments: list[AttachmentIn] = []
    updated_at: Optional[str] = None  # YYYY-MM-DD original date; None = live message (use today)
    owner_user_id: Optional[str] = None  # non-admin tenant id from per-user Baileys session; None = admin/legacy


class DocumentExtraction(BaseModel):
    doc_type: Optional[str] = None          # invoice, ewb, weight_slip, credit_note
    invoice_number: Optional[str] = None
    ewb_number: Optional[str] = None
    vehicle_number: Optional[str] = None
    material: Optional[str] = None
    quantity_kg: Optional[float] = None
    rate_per_kg: Optional[float] = None
    total_amount: Optional[float] = None
    sh_id: Optional[str] = None
    date: Optional[str] = None
    raw_text: Optional[str] = None          # one-sentence Gemini summary
    ocr_content: Optional[str] = None      # full markdown OCR text from Gemini
    ocr_fields: Optional[dict] = None      # full Gemini `fields` map (sent to marketplace, not stored here)


class ProcessedAttachment(BaseModel):
    filename: str
    local_path: Optional[str] = None
    mimetype: str
    caption: str = ""
    extraction: Optional[DocumentExtraction] = None
    s3_key: Optional[str] = None
    s3_url: Optional[str] = None
    marketplace_file_url: Optional[str] = None  # copy in the marketplace's bucket


class ProcessedMessage(BaseModel):
    """Fully classified and enriched message stored in DB."""
    message_id: str
    timestamp: str
    updated_at: Optional[str] = None  # YYYY-MM-DD original date
    group_id: str
    sender: str
    sender_phone: str
    text: str
    message_type: str
    category: str = "OTHER"
    sub_category: Optional[str] = None
    extracted_data: dict = Field(default_factory=dict)
    attachments: list[ProcessedAttachment] = []
    created_at: str = Field(default_factory=lambda: datetime.utcnow().isoformat())


class SummaryBullet(BaseModel):
    id: Optional[str] = None
    text: str
    type: str  # document_received, listing_created, margin_discussion, payment_claim, pending_action, other


class PendingAction(BaseModel):
    id: str
    seller_id: int
    type: str   # CREATE_LISTING, PROCESS_PAYMENT, FOLLOW_UP, RESOLVE_DISPUTE, REQUEST_DOCUMENT
    description: str
    material: Optional[str] = None
    reference: Optional[str] = None
    status: str = "open"            # open | resolved
    since: str                      # YYYY-MM-DD, immutable
    resolved_at: Optional[str] = None
    resolved_reason: Optional[str] = None
    resolved_by: Optional[str] = None  # 'llm' | 'user'


class SummaryStats(BaseModel):
    messages_today: int = 0
    listings_created_today: int = 0
    deals_finalized_today: int = 0
    documents_received_today: int = 0
    payment_claims_today: int = 0


class Summary(BaseModel):
    generated_at: str
    window: str
    seller_id: int
    summary_bullets: list[SummaryBullet]
    pending_actions: list[dict] = []   # snapshot of pending_actions table rows at save time
    stats: SummaryStats = Field(default_factory=SummaryStats)
    new_actions: list[dict] = []             # LLM-proposed new actions (rolling carry-forward)
    resolved_action_ids: list[dict] = []     # LLM-resolved action IDs (rolling carry-forward)
    updated_actions: list[dict] = []         # LLM-updated actions (rolling carry-forward)


class IngestResponse(BaseModel):
    message_id: str
    status: str
    category: str
    summary_updated: bool
