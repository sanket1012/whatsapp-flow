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

def _load_prompts() -> dict:
    path = Path(__file__).parent / "prompts.yml"
    with open(path) as f:
        return yaml.safe_load(f)

_PROMPTS = _load_prompts()
SYSTEM_PROMPT: str = _PROMPTS["email_classifier"]["system_prompt"]

# Singleton LLM client — created once, reused for all calls
_LLM: ChatGroq = ChatGroq(
    model=_model_name,
    api_key=GROQ_API_KEY,
    temperature=0,
    max_tokens=1024,
    model_kwargs={"response_format": {"type": "json_object"}},
)

CATEGORIES = [
    "SHIPMENT_NOTIFICATION",
    "SHIPMENT_LOADED",
    "DOCUMENT_SUBMISSION",
    "DOCUMENT_REVIEW",
    "DOCUMENT_ISSUE",
    "DOCUMENT_REJECTION",
    "DOCUMENT_RESUBMISSION",
    "DOCUMENT_APPROVAL",
    "PORTAL_UPLOAD",
    "PORTAL_ERROR",
    "STATUS_UPDATE",
    "ESCALATION",
    "ACTION_REQUEST",
    "ACKNOWLEDGEMENT",
    "WEIGHMENT_ISSUE",
    "OTHER",
]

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


async def classify_message(text: str, attachments: list[dict], context: str = "") -> dict:
    """Classify a single email message. Returns category, sub_category, extracted_data."""
    if not text.strip() and not attachments:
        return {
            "category": "OTHER",
            "sub_category": None,
            "extracted_data": {},
            "confidence": 1.0,
        }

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
                SystemMessage(content=SYSTEM_PROMPT),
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
            )
            done += 1
            if on_progress:
                on_progress(done)
            return result

    return list(await asyncio.gather(*[_one(it) for it in items]))
