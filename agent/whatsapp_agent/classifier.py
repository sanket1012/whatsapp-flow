import asyncio
import json
import os
from pathlib import Path
import yaml
from langchain_groq import ChatGroq
from langchain_core.messages import SystemMessage, HumanMessage
from json_repair import repair_json
from config import GROQ_API_KEY

_model_name = os.getenv("GROQ_CLASSIFY_MODEL", "openai/gpt-oss-120b")

def _load_prompt_cache() -> dict[str, str]:
    map_path = Path(__file__).parent / "prompt_map.yml"
    prompt_map: dict = yaml.safe_load(map_path.read_text())
    cache: dict[str, str] = {}
    for slug, filename in prompt_map.items():
        prompt_path = Path(__file__).parent / filename
        prompts = yaml.safe_load(prompt_path.read_text())
        cache[slug] = prompts["classifier"]["system_prompt"]
    return cache

_PROMPT_CACHE: dict[str, str] = _load_prompt_cache()

def _get_system_prompt(entity_type_slug: str | None) -> str:
    return _PROMPT_CACHE.get(entity_type_slug or "default", _PROMPT_CACHE["default"])

# Singleton LLM client — created once, reused for all calls
_LLM: ChatGroq = ChatGroq(
    model=_model_name,
    api_key=GROQ_API_KEY,
    temperature=0,
    max_tokens=1024,
    model_kwargs={"response_format": {"type": "json_object"}},
)


CATEGORIES = {
    # marketplace-seller / buyer / transporter categories
    "PRICE_NEGOTIATION",
    "DEAL_FINALIZATION",
    "LISTING_CREATION",
    "LISTING_APPROVAL",
    "DOCUMENT_SHARING",
    "DOCUMENT_REQUEST",
    "LOGISTICS_UPDATE",
    "SHIPMENT_CREATION",
    "DEDUCTION_DISCUSSION",
    "PAYMENT_CLAIMS",
    "APP_ISSUES",
    "OTHER",
    # marketplace-internal categories
    "AUCTION_LISTING",
    "AUCTION_INSPECTION",
    "AUCTION_PARTICIPATION",
    "DEAL_UPDATE",
    "FIELD_VISIT_REPORT",
    "BUYER_ONBOARDING",
    "DEAL_DISCUSSION",
    "INVENTORY_REQUEST",
    "BUSINESS_DEVELOPMENT",
    "PAYMENT_OPERATIONS",
    "INTERNAL_COORDINATION",
    # marketplace-product categories
    "TASK_UPDATE",
    "BUG_REPORT",
    "FEATURE_REQUEST",
    "MEETING_COORDINATION",
    "DECISION",
    "ESCALATION",
    "APP_ISSUES",
    "INFORMATION_SHARE",
    "ACTION_REQUEST",
    "ACKNOWLEDGEMENT",
}

# Map document_types values from extracted_data to canonical sub_category names
_DOC_TYPE_MAP = {
    "eway_bill": "eway_bill",
    "e-way bill": "eway_bill",
    "ewb": "eway_bill",
    "invoice": "invoice",
    "weighbridge_bill": "weighbridge_bill",
    "weighbridge bill": "weighbridge_bill",
    "weight slip": "weighbridge_bill",
    "weighment slip": "weighbridge_bill",
    "truck_photo": "truck_photo",
    "truck photo": "truck_photo",
}

def _resolve_sub_category(result: dict) -> dict:
    """
    If sub_category is ambiguous (None, 'multiple', 'multiple_issues', etc.),
    resolve it from document_types in extracted_data — pick the first recognizable type.
    """
    sub = result.get("sub_category")
    bad_values = {None, "null", "multiple", "multiple_issues", "other_document", ""}
    if sub not in bad_values:
        return result

    doc_types: list = result.get("extracted_data", {}).get("document_types", [])
    recognized = [_DOC_TYPE_MAP[str(dt).lower().strip()] for dt in doc_types if _DOC_TYPE_MAP.get(str(dt).lower().strip())]
    if len(recognized) > 1:
        result["sub_category"] = "multiple_documents"
    elif len(recognized) == 1:
        result["sub_category"] = recognized[0]
    else:
        result["sub_category"] = None
    return result


async def classify_message(
    text: str,
    attachments: list[dict],
    context: str = "",
    entity_type_slug: str | None = None,
    *,
    owner_user_id: str | None = None,
    seller_id: int | str | None = None,
    entity_type_id: int | None = None,
) -> dict:
    """Classify a single message. Returns category, sub_category, extracted_data.

    Per-user prompt override:
        When owner_user_id is set, we try to resolve a custom classifier prompt
        for (user, group, entity). If none exists, we fall back to the hardcoded
        entity-slug prompt below — so admin's behavior is exactly unchanged.
    """
    if not text.strip() and not attachments:
        return {
            "category": "OTHER",
            "sub_category": None,
            "extracted_data": {},
            "confidence": 1.0,
        }

    # Image-only messages with no OCR result and no text — if context is available,
    # let the LLM infer from context. If no context either, default to OTHER.
    has_ocr = any(a.get("ocr_summary") for a in attachments)
    if not text.strip() and attachments and not has_ocr and not context:
        return {
            "category": "OTHER",
            "sub_category": None,
            "extracted_data": {},
            "confidence": 0.5,
        }

    # If the caller is a non-admin user, try to resolve a per-user prompt.
    system_prompt: str = ""
    if owner_user_id:
        try:
            # Late import to avoid a circular ref (prompt_resolver imports mysql_storage,
            # which some of our other modules already touch).
            import sys as _sys
            _agent_dir = str(Path(__file__).resolve().parent.parent)
            if _agent_dir not in _sys.path:
                _sys.path.insert(0, _agent_dir)
            from prompt_resolver import resolve_prompt   # type: ignore
            system_prompt = await resolve_prompt(
                "classifier",
                user_id=owner_user_id,
                seller_id=seller_id,
                entity_type_id=entity_type_id,
            )
        except Exception as _e:
            # If the resolver blows up we fall through to the legacy path — never break admin.
            print(f"[classifier] resolver error, falling back: {_e}")

    if not system_prompt:
        system_prompt = _get_system_prompt(entity_type_slug)

    # Build user message
    parts = []
    if context:
        parts.append(f"Recent business context:\n{context}")
    if text.strip():
        parts.append(f"Message: {text}")
    if attachments:
        att_lines = []
        for a in attachments:
            line = f"{a.get('filename', 'file')} ({a.get('mimetype', 'unknown')})"
            if a.get("ocr_summary"):
                line += f" → [{a['ocr_summary']}]"
            att_lines.append(line)
        parts.append("Attachments:\n" + "\n".join(f"  - {l}" for l in att_lines))

    user_content = "\n".join(parts)

    try:
        response = await _LLM.ainvoke(
            [
                SystemMessage(content=system_prompt),
                HumanMessage(content=user_content),
            ]
        )
        raw = response.content.strip()
        result = json.loads(repair_json(raw))
        if not isinstance(result, dict):
            print(f"[classifier] non-dict result: {raw[:200]}")
            result = {"category": "OTHER", "sub_category": None, "extracted_data": {}, "confidence": 0.0}
        else:
            print(f"[classifier] → {result.get('category')} / {result.get('sub_category')} (conf={result.get('confidence')})")
    except Exception as e:
        print(f"[classifier] ERROR: {e} | raw={locals().get('raw', '')[:200]}")
        result = {"category": "OTHER", "sub_category": None, "extracted_data": {}, "confidence": 0.0, "error": str(e)[:100]}

    # Validate category
    if result.get("category") not in CATEGORIES:
        result["category"] = "OTHER"

    # If the LLM returned OTHER but sub_category signals a known internal category,
    # promote it. This catches cases where the model puts the right intent in
    # sub_category but falls back to OTHER for the top-level category.
    _SUB_TO_CATEGORY = {
        "auction_listing":      "AUCTION_LISTING",
        "inspection_report":    "AUCTION_INSPECTION",
        "bid_decision":         "AUCTION_PARTICIPATION",
        "po_update":            "DEAL_UPDATE",
        "storefront_visit":     "FIELD_VISIT_REPORT",
        "onboarding":           "BUYER_ONBOARDING",
        "price_discussion":     "DEAL_DISCUSSION",
        "lot_request":          "INVENTORY_REQUEST",
        "platform_meeting":     "BUSINESS_DEVELOPMENT",
        "vendor_outreach":      "BUSINESS_DEVELOPMENT",
        "channel_scoping":      "BUSINESS_DEVELOPMENT",
        "payment_approval":     "PAYMENT_OPERATIONS",
        "osv_closure":          "PAYMENT_OPERATIONS",
        "ledger_reconciliation":"PAYMENT_OPERATIONS",
        "compliance_filing":    "PAYMENT_OPERATIONS",
        "payment_followup":     "PAYMENT_OPERATIONS",
    }
    if result.get("category") == "OTHER":
        sub = (result.get("sub_category") or "").lower().strip()
        promoted = _SUB_TO_CATEGORY.get(sub)
        if promoted:
            result["category"] = promoted

    # Resolve ambiguous sub_category from document_types
    result = _resolve_sub_category(result)

    return result


async def classify_messages_batch(
    items: list[dict],
    concurrency: int = 20,
    on_progress: callable = None,
) -> list[dict]:
    """
    Classify a list of items in parallel, bounded by concurrency.

    Each item: {"text": str, "attachments": list[dict], "context": str}
    Returns list of classification dicts in the same order.
    """
    sem = asyncio.Semaphore(concurrency)
    done = 0

    async def _one(item: dict) -> dict:
        nonlocal done
        async with sem:
            result = await classify_message(
                item.get("text", ""),
                item.get("attachments", []),
                context=item.get("context", ""),
                entity_type_slug=item.get("entity_type_slug"),
            )
            done += 1
            if on_progress:
                on_progress(done)
            return result

    return list(await asyncio.gather(*[_one(it) for it in items]))
