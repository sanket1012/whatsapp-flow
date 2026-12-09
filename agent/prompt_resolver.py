"""prompt_resolver.py — look up the right prompt for (user, resource, template)
and render it with the user's saved variable values.

Resolution order (falls through on miss or when caller has no scoping info):
  1) group-level user_prompt        (resource_scope='group',       resource_id=<seller.id>)
  2) entity-level user_prompt       (resource_scope='entity',      resource_id=<entity_type.id>)
  3) user default                   (resource_scope='user_default',resource_id IS NULL)
  4) built-in prompt_templates.base_template rendered with the template's own defaults

Admin flows never pass user_id, so they always fall through to step 4 → behavior
identical to the old hard-coded prompt.
"""
from __future__ import annotations
import json
import re
from typing import Any
import aiomysql
from mysql_storage import get_pool


_VAR_RE = re.compile(r"\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}")


def _render(template: str, values: dict[str, Any]) -> str:
    """Replace {{var}} in template. Lists join with ', '. Missing vars stay literal
    so we can spot them during debugging instead of silently dropping."""
    def sub(match):
        name = match.group(1)
        v = values.get(name)
        if v is None:
            return "{{" + name + "}}"
        if isinstance(v, list):
            return ", ".join(str(x) for x in v)
        return str(v)
    return _VAR_RE.sub(sub, template)


async def _fetch_template(cur, template_slug: str) -> dict | None:
    await cur.execute(
        "SELECT id, slug, base_template, fillable_vars FROM prompt_templates WHERE slug = %s LIMIT 1",
        (template_slug,),
    )
    row = await cur.fetchone()
    if not row:
        return None
    return {
        "id": row["id"],
        "slug": row["slug"],
        "base_template": row["base_template"],
        "fillable_vars": json.loads(row["fillable_vars"]) if isinstance(row["fillable_vars"], str) else (row["fillable_vars"] or []),
    }


async def _fetch_user_prompt(
    cur,
    user_id: str,
    template_id: int,
    scope: str,
    resource_id: str | None,
) -> dict | None:
    """Find the active enabled user_prompt matching this scope, if any."""
    if scope == "user_default":
        await cur.execute(
            """SELECT id, name, values_json, version
                 FROM user_prompts
                WHERE user_id = %s AND template_id = %s AND resource_scope = 'user_default'
                  AND is_active = 1 AND enabled = 1
                ORDER BY version DESC LIMIT 1""",
            (user_id, template_id),
        )
    else:
        await cur.execute(
            """SELECT id, name, values_json, version
                 FROM user_prompts
                WHERE user_id = %s AND template_id = %s
                  AND resource_scope = %s AND resource_id = %s
                  AND is_active = 1 AND enabled = 1
                ORDER BY version DESC LIMIT 1""",
            (user_id, template_id, scope, resource_id),
        )
    row = await cur.fetchone()
    if not row:
        return None
    values = row["values_json"]
    if isinstance(values, str):
        values = json.loads(values)
    return {"id": row["id"], "name": row["name"], "values": values or {}, "version": row["version"]}


def _defaults_from_template(template: dict) -> dict[str, Any]:
    return {v["name"]: v.get("default") for v in template.get("fillable_vars", [])}


async def resolve_prompt(
    template_slug: str,
    *,
    user_id: str | None = None,
    seller_id: int | str | None = None,
    entity_type_id: int | None = None,
) -> str:
    """
    Return the rendered prompt string.

    Falls back gracefully:
      no template row → empty string caller should replace with hardcoded default
      no user match → template defaults
    """
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            template = await _fetch_template(cur, template_slug)
            if not template:
                return ""

            values = _defaults_from_template(template)
            source = "system_default"
            version: int | None = None

            matched: dict | None = None
            if user_id:
                # 1. Group-level override
                if seller_id is not None:
                    matched = await _fetch_user_prompt(cur, user_id, template["id"], "group", str(seller_id))
                    if matched:
                        source = f"group({seller_id})"
                        version = matched["version"]

                # 2. Entity-level default (only if we didn't already match a group)
                if matched is None and entity_type_id is not None:
                    matched = await _fetch_user_prompt(cur, user_id, template["id"], "entity", str(entity_type_id))
                    if matched:
                        source = f"entity({entity_type_id})"
                        version = matched["version"]

                # 3. User's global default
                if matched is None:
                    matched = await _fetch_user_prompt(cur, user_id, template["id"], "user_default", None)
                    if matched:
                        source = "user_default"
                        version = matched["version"]

            # If the saved prompt stored a `raw` string (new edit-as-plaintext flow),
            # return it verbatim. Otherwise treat any values as fillable-var overrides
            # (legacy flow) and render the template.
            if matched:
                raw = (matched["values"] or {}).get("raw")
                if isinstance(raw, str) and raw.strip():
                    return raw
                values = {**values, **(matched["values"] or {})}

            rendered = _render(template["base_template"], values)
            # Attach a tiny debug line so it shows up in trace when needed.
            # (Comment out if you don't want it in production logs.)
            # print(f"[prompt_resolver] slug={template_slug} source={source} version={version}")
            return rendered


async def render_preview(template_slug: str, values: dict[str, Any]) -> str:
    """Render a preview given raw variable values (for the UI preview panel)."""
    pool = await get_pool()
    async with pool.acquire() as conn:
        async with conn.cursor(aiomysql.DictCursor) as cur:
            template = await _fetch_template(cur, template_slug)
            if not template:
                return ""
            defaults = _defaults_from_template(template)
            return _render(template["base_template"], {**defaults, **(values or {})})
