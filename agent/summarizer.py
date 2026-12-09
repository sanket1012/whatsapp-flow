import json
import os
from datetime import datetime, timezone
from pathlib import Path
import yaml
from langchain_groq import ChatGroq
from langchain_core.messages import SystemMessage, HumanMessage
from json_repair import repair_json
import uuid
from config import GROQ_API_KEY

def _load_prompt_cache() -> dict[str, str]:
    map_path = Path(__file__).parent / "whatsapp_agent" / "prompt_map.yml"
    prompt_map: dict = yaml.safe_load(map_path.read_text())
    cache: dict[str, str] = {}
    for slug, filename in prompt_map.items():
        prompt_path = Path(__file__).parent / "whatsapp_agent" / filename
        prompts = yaml.safe_load(prompt_path.read_text())
        cache[slug] = prompts["summarizer"]["system_prompt"]
    return cache

_PROMPT_CACHE: dict[str, str] = _load_prompt_cache()

# Load the email summarizer prompt from the top-level prompts.yml
_EMAIL_SUMMARIZER_PROMPT: str = yaml.safe_load(
    (Path(__file__).parent / "prompts.yml").read_text()
)["summarizer"]["system_prompt"]

# Slugs that should use the email summarizer prompt
_EMAIL_SLUGS = {"marketplace-shipment"}

def _get_system_prompt(entity_type_slug: str | None) -> str:
    if entity_type_slug in _EMAIL_SLUGS:
        return _EMAIL_SUMMARIZER_PROMPT
    return _PROMPT_CACHE.get(entity_type_slug or "default", _PROMPT_CACHE["default"])


def get_llm() -> ChatGroq:
    return ChatGroq(
        model="openai/gpt-oss-120b",
        api_key=GROQ_API_KEY,
        temperature=0,
        max_tokens=4096,
    )


def _format_messages_for_prompt(messages: list[dict], sender_roles: dict[str, str] | None = None) -> str:
    lines = []
    roles = sender_roles or {}
    for msg in messages:
        ts = msg.get("timestamp", "")[:16].replace("T", " ")
        sender = msg.get("sender", "Unknown")
        role = roles.get(sender, "")
        role_tag = f" [{role}]" if role else ""
        text = msg.get("text", "").strip()
        category = msg.get("category", "OTHER")
        sub_category = msg.get("sub_category") or ""
        raw_atts = msg.get("attachments", "[]")
        attachments = raw_atts if isinstance(raw_atts, list) else json.loads(raw_atts)

        # Extract affected_document from metadata for DOCUMENT_ISSUE / WEIGHMENT_ISSUE
        affected_doc = ""
        raw_meta = msg.get("extracted_data") or "{}"
        try:
            meta = json.loads(raw_meta) if isinstance(raw_meta, str) else raw_meta
            if isinstance(meta, dict):
                affected_doc = meta.get("affected_document") or ""
        except Exception:
            pass

        cat_label = category
        if sub_category:
            cat_label += f" / {sub_category}"
        if affected_doc and affected_doc not in ("null", ""):
            cat_label += f" [{affected_doc}]"

        line = f"[{ts}] {sender}{role_tag} ({cat_label})"
        if text:
            line += f": {text}"
        if attachments:
            for att in attachments:
                if not isinstance(att, dict):
                    continue
                ext_data = att.get("extraction") or {}
                doc_type = ext_data.get("doc_type")
                if doc_type:
                    parts = [doc_type]
                    if ext_data.get("invoice_number"): parts.append(f"Invoice #{ext_data['invoice_number']}")
                    if ext_data.get("sh_id"):          parts.append(f"SH {ext_data['sh_id']}")
                    if ext_data.get("ewb_number"):     parts.append(f"EWB #{ext_data['ewb_number']}")
                    if ext_data.get("vehicle_number"): parts.append(f"Vehicle {ext_data['vehicle_number']}")
                    if ext_data.get("material"):       parts.append(ext_data["material"])
                    if ext_data.get("quantity_kg"):    parts.append(f"{ext_data['quantity_kg']}kg")
                    if ext_data.get("rate_per_kg"):    parts.append(f"₹{ext_data['rate_per_kg']}/kg")
                    if ext_data.get("total_amount"):   parts.append(f"₹{ext_data['total_amount']} total")
                    if ext_data.get("date"):           parts.append(f"dated {ext_data['date']}")
                    if ext_data.get("raw_text"):       parts.append(f'"{ext_data["raw_text"]}"')
                    line += f" [Doc: {', '.join(parts)}]"
                    if ext_data.get("ocr_content"):
                        line += f"\n  [OCR: {ext_data['ocr_content'][:500]}]"
                elif att.get("filename"):
                    line += f" [Attachment: {att['filename']}]"
        lines.append(line)
    return "\n".join(lines)


async def generate_summary(
    seller: int,
    messages: list[dict],
    stats: dict,
    open_actions: list[dict],
    date: str | None = None,
    previous_summary: dict | None = None,
    current_day_summary: dict | None = None,
    sender_roles: dict[str, str] | None = None,
    scope_shipment_id: str | None = None,
    entity_type_slug: str | None = None,
    tail_msgs: list[dict] | None = None,
    prior_summaries: list[dict] | None = None,
    *,
    owner_user_id: str | None = None,
    seller_id: int | str | None = None,
    entity_type_id: int | None = None,
) -> dict:
    """Generate a business summary from the message window using Groq LLM.

    Returns dict with keys: summary_bullets, new_actions, resolved_action_ids, stats, generated_at, window, seller.
    The LLM only suggests new_actions + resolved_action_ids — carry-forward is handled by the caller.
    """
    window_date = date or datetime.now(timezone.utc).strftime("%Y-%m-%d")

    if not messages:
        return {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "window": window_date,
            "seller": seller,
            "summary_bullets": [{"text": "No messages on this day.", "type": "other"}],
            "new_actions": [],
            "resolved_action_ids": [],
            "stats": stats,
        }

    message_text = _format_messages_for_prompt(messages, sender_roles)


    # print("------------------------------------")
    # print(message_text)
    # print("------------------------------------")

    # ── Extract running-today state ──────────────────────────────────────────
    cds_bullets = []
    cds_actions = []
    cds_resolved = []
    cds_updated = []
    if current_day_summary:
        cds_bullets = [b for b in current_day_summary.get("summary_bullets", []) if isinstance(b, dict)]
        cds_actions = [a for a in current_day_summary.get("new_actions", []) if isinstance(a, dict)]
        cds_resolved = [r for r in current_day_summary.get("resolved_action_ids", []) if isinstance(r, dict)]
        cds_updated = [a for a in current_day_summary.get("updated_actions", []) if isinstance(a, dict)]
    # NOTE: no more seeding of cds_bullets from previous_summary. Each day's
    # saved summary contains ONLY that day's generated/updated bullets. Prior
    # days go into prev_context below as READ-ONLY reference.

    # ── 1. Previous days' summaries (read-only, capped at 30 bullets total) ──
    prev_context = ""
    _hist: list[dict] = list(prior_summaries or [])
    if not _hist and previous_summary:
        _hist = [previous_summary]
    if _hist:
        MAX_HISTORY_BULLETS = 30
        chunks: list[str] = []
        total = 0
        # oldest → newest so the LLM sees a chronological flow
        for ps in _hist:
            date_lbl = ps.get("window", "prior day")
            bullets = [b for b in ps.get("summary_bullets", []) if isinstance(b, dict)]
            if not bullets:
                continue
            remaining = MAX_HISTORY_BULLETS - total
            if remaining <= 0:
                break
            bullets = bullets[:remaining]
            block = f"  {date_lbl}:\n" + "\n".join(f"    - {b.get('text', '')}" for b in bullets)
            chunks.append(block)
            total += len(bullets)
        if chunks:
            prev_context = ("\n\nYESTERDAY'S SUMMARY (read-only reference — do NOT re-emit; "
                            "add today's new bullets only):\n" + "\n".join(chunks))

    # ── 2. Today's summary bullets (with IDs, can update) ─────────────────
    # Prompt-side cap only: show LLM the last N bullets so context stays lean.
    # The saved row keeps ALL of today's bullets (UI needs them uncapped).
    _PROMPT_BULLETS_CAP = 30
    today_bullets_text = ""
    if cds_bullets:
        shown = cds_bullets[-_PROMPT_BULLETS_CAP:]
        header = "\n\nTODAY'S SUMMARY SO FAR (update existing by ID, or add new):"
        if len(cds_bullets) > len(shown):
            header += f"  (showing last {len(shown)} of {len(cds_bullets)} — earlier ones exist but are hidden from context)"
        today_bullets_text = header + "\n"
        today_bullets_text += "\n".join(
            f"  - ID:{b.get('id','')} [{b.get('type','')}] {b.get('text','')}"
            for b in shown
        )

    # ── 3. Unified OPEN ACTIONS list (DB + today's new, minus resolved) ──
    resolved_ids = {r.get("id") for r in cds_resolved}
    updated_by_id = {a["id"]: a for a in cds_updated if a.get("id")}

    all_open = []
    seen_ids = set()
    # DB open actions (already excludes resolved from previous batches;
    # apply today's updates as belt-and-suspenders)
    for a in open_actions:
        aid = a["id"]
        if aid in resolved_ids:
            continue
        seen_ids.add(aid)
        # Use today's updated description if available, else DB description
        src = updated_by_id.get(aid, a)
        desc = src.get("description", a["description"])
        mat = src.get("material", a.get("material"))
        ref = src.get("reference", a.get("reference"))
        line = f"  - ID:{aid} [{a['type']}] {desc} (since {a['since']})"
        if mat:
            line += f" material={mat}"
        if ref:
            line += f" ref={ref}"
        all_open.append(line)
    # Today's new actions not yet in DB (created in current batch)
    for a in cds_actions:
        aid = a.get("id", "")
        if aid in resolved_ids or aid in seen_ids:
            continue
        src = updated_by_id.get(aid, a)
        line = f"  - ID:{aid} [{src.get('type', a.get('type',''))}] {src.get('description', a.get('description',''))} (since today)"
        if src.get("material"):
            line += f" material={src['material']}"
        if src.get("reference"):
            line += f" ref={src['reference']}"
        all_open.append(line)

    open_actions_text = ""
    if all_open:
        open_actions_text = "\n\nOPEN ACTIONS (resolve if done, update if partially progressed, omit to keep as-is):\n"
        open_actions_text += "\n".join(all_open)

    # Resolved today — read-only context so LLM knows what's done
    resolved_text = ""
    if cds_resolved:
        resolved_text = "\n\nRESOLVED TODAY (do NOT re-create these):\n"
        resolved_text += "\n".join(
            f"  - ID:{r.get('id','')} reason: {r.get('resolved_reason','')}"
            for r in cds_resolved
        )

    scope_line = (
        f"\n\nSCOPE: Summarize activity for shipment {scope_shipment_id} ONLY. "
        f"All summary bullets and actions must reference {scope_shipment_id}. "
        f"Ignore content about other shipment IDs."
        if scope_shipment_id else ""
    )

    tail_text = ""
    if tail_msgs:
        tail_formatted = _format_messages_for_prompt(tail_msgs, sender_roles)
        tail_text = (
            "\n\nRECENT CONTEXT (already summarised — for reference only, do NOT re-summarise):\n"
            f"{tail_formatted}"
        )

    user_content = (
        f"Seller: {seller}\n"
        f"Date: {window_date}\n"
        f"Messages today: {stats.get('messages_today', len(messages))}"
        f"{scope_line}"
        f"{prev_context}"
        f"{today_bullets_text}"
        f"{open_actions_text}"
        f"{resolved_text}"
        f"{tail_text}\n\n"
        f"MESSAGES TO PROCESS NOW:\n{message_text}\n\n"
        f"Respond with the JSON summary object only."
    )
    print("------------------------------------")
    print(user_content)
    print("------------------------------------")
    # Per-user prompt override (non-admin). If owner_user_id isn't explicitly passed
    # we look up the seller row to find its owner — that keeps every existing call
    # site working without threading new kwargs through 5 layers.
    system_prompt: str = ""
    _owner = owner_user_id
    _sid = seller_id if seller_id is not None else (seller if isinstance(seller, (int, str)) and str(seller).isdigit() else None)
    _etype_id = entity_type_id
    if not _owner and _sid is not None:
        try:
            from mysql_storage import get_seller_by_id
            _rec = await get_seller_by_id(str(_sid))
            if _rec:
                _owner = _rec.get("owner_user_id")
                _etype_id = _etype_id or _rec.get("entity_type_id")
        except Exception:
            pass
    # Treat only real non-admin users as owners; admin id → skip resolver.
    if _owner == "00000000-0000-0000-0000-000000000001":
        _owner = None
    if _owner:
        try:
            from prompt_resolver import resolve_prompt  # type: ignore
            system_prompt = await resolve_prompt(
                "summarizer",
                user_id=_owner,
                seller_id=_sid,
                entity_type_id=_etype_id,
            )
        except Exception as _e:
            print(f"[summarizer] resolver error, falling back: {_e}")
    if not system_prompt:
        system_prompt = _get_system_prompt(entity_type_slug)
    llm = get_llm()
    response = await llm.ainvoke([
        SystemMessage(content=system_prompt),
        HumanMessage(content=user_content),
    ])

    raw = response.content.strip()
    if raw.startswith("```"):
        raw = raw.split("```")[1]
        if raw.startswith("json"):
            raw = raw[4:]



    try:
        parsed = json.loads(repair_json(raw))
        print(json.dumps(parsed, indent=4))
        if not isinstance(parsed, dict):
            print(f"[summarizer] LLM returned non-dict: {raw[:200]}")
            parsed = {}
    except Exception as e:
        print(f"[summarizer] JSON parse error: {e} | raw: {raw[:200]}")
        parsed = {}

    


    llm_new_actions = [a for a in parsed.get("new_actions", []) if isinstance(a, dict)]
    llm_resolved_ids = [r for r in parsed.get("resolved_action_ids", []) if isinstance(r, dict)]

    # After parsing LLM response, extract updated_actions
    llm_updated_actions = [a for a in parsed.get("updated_actions", []) if isinstance(a, dict)]

    cds_updated_actions = [a for a in (current_day_summary or {}).get("updated_actions", []) if isinstance(a, dict)]

    combined_new_actions = cds_actions + llm_new_actions
    combined_resolved_ids = cds_resolved + llm_resolved_ids



    seen_resolved = set()
    final_resolved = []
    for r in combined_resolved_ids:
        rid = r.get("id")
        if rid and rid not in seen_resolved:
            final_resolved.append(r)
            seen_resolved.add(rid)

    # Step 2 — build final_updated_actions, excluding resolved ones
    updates_by_id = {a["id"]: a for a in cds_updated_actions}
    for a in llm_updated_actions:
        if a.get("id"):
            updates_by_id[a["id"]] = a
    final_updated_actions = [
        a for a in updates_by_id.values()
        if a.get("id") not in seen_resolved  # ← don't update what's being closed
    ]

    # Step 3 — build final_actions, excluding updated/resolved ones
    updated_ids = {a["id"] for a in final_updated_actions if a.get("id")}
    seen_actions = set()
    final_actions = []
    for a in combined_new_actions:
        aid = a.get("id")
        if aid in updated_ids or aid in seen_resolved:
            continue
        key = (a.get("type"), a.get("description"), a.get("reference"))
        if key not in seen_actions:
            if not a.get("id"):
                a["id"] = str(uuid.uuid4())
            final_actions.append(a)
            seen_actions.add(key)

    new_bullets = parsed.get("new_summary_bullets", [])
    updates = {u["id"]: u for u in parsed.get("updated_summary_bullets", []) if "id" in u}

    final_bullets = []

    # Process existing bullets (apply LLM updates)
    for b in cds_bullets:
        bid = b.get("id")
        if bid in updates:
            final_bullets.append({**b, **updates[bid]})
        else:
            final_bullets.append(b)

    # Append new bullets (assign IDs)
    for nb in new_bullets:
        nb["id"] = nb.get("id") or str(uuid.uuid4())
        final_bullets.append(nb)

    # If there were no existing bullets and the LLM put things in updated_summary_bullets
    # (which it sometimes does for first-time summaries), promote them to new bullets.
    if not cds_bullets and not new_bullets and updates:
        for u in updates.values():
            u["id"] = u.get("id") or str(uuid.uuid4())
            final_bullets.append(u)


    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "window": window_date,
        "seller": seller,
        "summary_bullets": final_bullets,
        "new_actions": final_actions,
        "resolved_action_ids": final_resolved,
        "updated_actions": final_updated_actions,
        "stats": stats,
    }
