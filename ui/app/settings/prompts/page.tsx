"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

interface Template {
  id: number;
  slug: string;
  label: string;
  description: string;
  base_template: string;
  default_rendered: string;  // fully-rendered starter text
}

interface UserPrompt {
  id: number;
  template_slug: string;
  template_label: string;
  resource_type: string;
  resource_id: string | null;
  resource_scope: "user_default" | "entity" | "group";
  name: string;
  values: Record<string, unknown>;
  version: number;
  is_active: boolean;
  enabled: boolean;
  created_at: string;
}

interface Seller { id: number; name: string; }
interface EntityType { id: number; slug: string; label: string; }

export default function PromptsSettingsPage() {
  const params = useSearchParams();
  const qpScope = params.get("scope") as "group" | "entity" | "user_default" | null;
  const qpResourceId = params.get("resource_id");
  const qpTemplate = params.get("template");

  const [templates, setTemplates] = useState<Template[]>([]);
  const [prompts, setPrompts] = useState<UserPrompt[]>([]);
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [entities, setEntities] = useState<EntityType[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Editor state — flip to plaintext (single textarea holds the ENTIRE prompt).
  // scopeLocked=true means the user opened the editor from a "⚙ Prompts" button
  // that already specified the scope — hide the switcher to make the intent obvious.
  const [editing, setEditing] = useState<{
    templateSlug: string;
    editingId: number | null;
    name: string;
    scope: "user_default" | "entity" | "group";
    resourceId: string | null;
    raw: string;
    scopeLocked: boolean;
  } | null>(null);
  const [saving, setSaving] = useState(false);

  const currentTemplate = useMemo(
    () => editing ? templates.find((t) => t.slug === editing.templateSlug) : undefined,
    [editing, templates]
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [t, p, s, e] = await Promise.all([
        fetch("/api/prompts/templates").then((r) => r.json()),
        fetch("/api/prompts").then((r) => r.json()),
        fetch("/whatsapp/api/sellers").then((r) => r.ok ? r.json() : []).catch(() => []),
        fetch("/email/api/entity-types").then((r) => r.ok ? r.json() : []).catch(() => []),
      ]);
      setTemplates(t.templates ?? []);
      setPrompts(p.prompts ?? []);
      setSellers(Array.isArray(s) ? s : []);
      setEntities(Array.isArray(e) ? e : []);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function startCreate(template: Template, seed?: { scope?: "group" | "entity" | "user_default"; resourceId?: string | null; scopeLocked?: boolean }) {
    const scope = (seed?.scope as "user_default" | "entity" | "group") ?? "user_default";
    const resourceId = seed?.resourceId ?? null;

    // For group overrides, seed the textarea with the *entity* prompt (or system
    // default if the user hasn't customized the entity yet) — this matches the
    // resolver's fallback chain, so the user can start from what's currently
    // effective and tweak.
    let initialRaw = template.default_rendered;
    if (scope === "group" && resourceId) {
      try {
        const res = await fetch(
          `/api/prompts/parent?template=${encodeURIComponent(template.slug)}&scope=group&resource_id=${encodeURIComponent(resourceId)}`
        );
        if (res.ok) {
          const d = await res.json();
          if (typeof d.text === "string" && d.text.trim()) initialRaw = d.text;
        }
      } catch { /* fall back to template default */ }
    }

    setEditing({
      templateSlug: template.slug,
      editingId: null,
      name: `${template.label} — custom`,
      scope,
      resourceId,
      raw: initialRaw,
      scopeLocked: !!seed?.scopeLocked,
    });
  }

  function startEdit(p: UserPrompt, opts?: { scopeLocked?: boolean }) {
    const template = templates.find((t) => t.slug === p.template_slug);
    const savedRaw = typeof p.values?.raw === "string" ? String(p.values.raw) : "";
    setEditing({
      templateSlug: p.template_slug,
      editingId: p.id,
      name: p.name,
      scope: p.resource_scope,
      resourceId: p.resource_id,
      raw: savedRaw || (template?.default_rendered ?? ""),
      scopeLocked: !!opts?.scopeLocked,
    });
  }

  // Note: we no longer auto-open the editor from URL params.
  // Instead, when scope+resource are in the URL, all 3 template cards render
  // in that scope context — the user picks which one to edit.

  async function save() {
    if (!editing || !currentTemplate) return;
    setSaving(true);
    try {
      const body = {
        template_slug: editing.templateSlug,
        resource_type: "whatsapp",
        resource_scope: editing.scope,
        resource_id: editing.scope === "user_default" ? null : editing.resourceId,
        name: editing.name,
        values: { raw: editing.raw },
      };
      const url = editing.editingId ? `/api/prompts/${editing.editingId}` : "/api/prompts";
      const method = editing.editingId ? "PATCH" : "POST";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
      setFlash({ kind: "ok", text: `Saved — new version v${j.version}` });
      setEditing(null);
      await load();
    } catch (e) {
      setFlash({ kind: "err", text: String(e) });
    } finally {
      setSaving(false);
    }
  }

  async function resetToDefault() {
    if (!editing || !currentTemplate) return;
    // For group scope, load the entity prompt (or system default if the user
    // hasn't customized the entity). For other scopes, use the built-in template.
    if (editing.scope === "group" && editing.resourceId) {
      if (!confirm("Load the entity prompt into the editor? Unsaved edits will be lost.")) return;
      try {
        const res = await fetch(
          `/api/prompts/parent?template=${encodeURIComponent(editing.templateSlug)}&scope=group&resource_id=${encodeURIComponent(editing.resourceId)}`
        );
        const d = await res.json();
        setEditing({ ...editing, raw: String(d.text ?? currentTemplate.default_rendered) });
      } catch {
        setEditing({ ...editing, raw: currentTemplate.default_rendered });
      }
      return;
    }
    if (!confirm("Discard your edits and reset to the template default?")) return;
    setEditing({ ...editing, raw: currentTemplate.default_rendered });
  }

  async function toggleEnabled(id: number) {
    const res = await fetch(`/api/prompts/${id}/toggle`, { method: "POST" });
    if (res.ok) await load();
  }

  async function del(id: number) {
    if (!confirm("Delete this prompt version? History is preserved.")) return;
    const res = await fetch(`/api/prompts/${id}`, { method: "DELETE" });
    if (res.ok) await load();
  }

  const activePrompts = prompts.filter((p) => p.is_active);
  const promptsByTemplate = useMemo(() => {
    const m = new Map<string, UserPrompt[]>();
    for (const p of activePrompts) {
      const arr = m.get(p.template_slug) ?? [];
      arr.push(p);
      m.set(p.template_slug, arr);
    }
    return m;
  }, [activePrompts]);

  function scopeLabel(p: UserPrompt): string {
    if (p.resource_scope === "user_default") return "Default (all your groups & emails)";
    if (p.resource_scope === "group") {
      const s = sellers.find((s) => String(s.id) === p.resource_id);
      return `Group: ${s?.name ?? p.resource_id}`;
    }
    const e = entities.find((e) => String(e.id) === p.resource_id);
    return `Entity: ${e?.label ?? e?.slug ?? p.resource_id}`;
  }

  return (
    <div className="min-h-screen bg-[#F6F6F6]">
      <header className="bg-white border-b border-[#EAECF0] px-6 h-[64px] flex items-center gap-3">
        <Link href="/whatsapp" className="text-[#667085] hover:text-[#344054] text-xs">← Dashboard</Link>
        <span className="text-[#EAECF0]">/</span>
        <span className="font-semibold text-sm text-[#101828]">Prompt configuration</span>
      </header>

      <div className="max-w-5xl mx-auto p-6">
        {flash && (
          <div className={`mb-4 rounded-xl px-4 py-2.5 text-xs border cursor-pointer ${flash.kind === "ok"
            ? "bg-emerald-50 border-emerald-200 text-emerald-700"
            : "bg-red-50 border-red-200 text-red-700"}`}
            onClick={() => setFlash(null)}>
            {flash.text} <span className="text-[10px] opacity-60 ml-2">(click to dismiss)</span>
          </div>
        )}
        {loading && <p className="text-sm text-[#667085]">Loading…</p>}
        {error && <p className="text-sm text-red-600 font-mono">{error}</p>}

        {!loading && !editing && (() => {
          // If arrived from a "⚙ Prompts" button on entity/group, list is filtered
          // to that scope — user sees all 3 templates but only the prompt(s) that
          // belong to the current entity/group are shown, and "+ New prompt" pre-locks
          // the scope for them.
          const scoped = !!(qpScope && qpResourceId);
          const contextLabel = scoped
            ? (qpScope === "group"
                ? `Group: ${sellers.find((s) => String(s.id) === qpResourceId)?.name ?? qpResourceId}`
                : `Entity: ${entities.find((e) => String(e.id) === qpResourceId)?.label ?? qpResourceId}`)
            : "";
          return (
            <>
              {scoped && (
                <div className={`mb-4 rounded-xl border px-4 py-3 ${
                  qpScope === "group"
                    ? "border-amber-200 bg-amber-50 text-amber-900"
                    : "border-[#B2DDFF] bg-[#EFF4FF] text-[#004EEB]"
                }`}>
                  <p className="text-xs font-semibold">
                    {qpScope === "group" ? "Group-level overrides" : "Entity-level defaults"} · <span className="font-normal">{contextLabel}</span>
                  </p>
                  <p className="text-[11px] opacity-80 mt-0.5">
                    {qpScope === "group"
                      ? "These prompts apply only to this group and override the entity default."
                      : "These prompts apply to every group in this entity unless a group override exists."}
                  </p>
                </div>
              )}

              <div className="space-y-4">
                {templates.map((t) => {
                  // Single-slot model: at most ONE active prompt per (template, scope, resource).
                  // Unscoped view falls back to the user_default slot.
                  const all = promptsByTemplate.get(t.slug) ?? [];
                  const targetScope = qpScope ?? "user_default";
                  const targetResource = qpResourceId ?? null;
                  const current = all.find((p) =>
                    p.resource_scope === targetScope &&
                    String(p.resource_id ?? "") === String(targetResource ?? "") &&
                    p.is_active
                  );
                  const isCustomized = !!current;

                  const handleEdit = () => {
                    if (current) startEdit(current, { scopeLocked: scoped });
                    else startCreate(t, { scope: targetScope, resourceId: targetResource, scopeLocked: scoped });
                  };
                  const handleReset = async () => {
                    if (!current) return;
                    const fallbackName = targetScope === "group"
                      ? "the entity prompt (or system default if none)"
                      : targetScope === "entity"
                        ? "the built-in system default"
                        : "the built-in default";
                    if (!confirm(`Reset ${t.label} for this ${targetScope === "group" ? "group" : targetScope === "entity" ? "entity" : "scope"}? It will fall back to ${fallbackName}.`)) return;
                    await fetch(`/api/prompts/${current.id}`, { method: "DELETE" });
                    await load();
                  };

                  return (
                    <div key={t.id} className="bg-white border border-[#EAECF0] rounded-xl overflow-hidden">
                      <div className="px-5 py-4 flex items-start justify-between gap-4">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className="font-semibold text-sm text-[#101828]">{t.label}</p>
                            {isCustomized ? (
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                                Customized
                              </span>
                            ) : (
                              <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-gray-50 text-gray-500 border border-gray-200">
                                Default
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[#667085] mt-1">{t.description}</p>
                          <p className="text-[10px] text-[#98A2B3] mt-1 font-mono">{t.slug}</p>
                        </div>
                        <div className="flex items-center gap-2 flex-shrink-0">
                          {isCustomized && (
                            <button onClick={handleReset}
                              className="text-xs text-red-500 hover:text-red-700 px-2.5 py-1.5 rounded-lg border border-red-100 hover:border-red-300 whitespace-nowrap">
                              {targetScope === "group"
                                ? "Reset to entity prompt"
                                : targetScope === "entity"
                                  ? "Reset to system default"
                                  : "Reset to default"}
                            </button>
                          )}
                          <button onClick={handleEdit}
                            className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-[#004EEB] hover:bg-[#155EEF] text-white whitespace-nowrap">
                            {targetScope === "group" ? "Group override" : "Edit prompt"}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          );
        })()}

        {editing && currentTemplate && (
          <div className="bg-white border border-[#EAECF0] rounded-xl p-5">
            <div className="flex items-center justify-between mb-4">
              <div>
                <p className="text-sm font-semibold text-[#101828]">
                  {editing.editingId ? "Edit prompt" : "New prompt"}
                </p>
                <p className="text-[11px] text-[#667085]">Template: {currentTemplate.label}</p>
              </div>
              <div className="flex items-center gap-2">
                <button onClick={resetToDefault}
                  className="text-xs text-[#667085] hover:text-[#004EEB] px-2 py-1 rounded border border-[#EAECF0] hover:border-[#B2DDFF]"
                  title={editing.scope === "group"
                    ? "Replace the editor with your current entity prompt"
                    : "Replace the editor with the built-in default"}>
                  ↻ {editing.scope === "group" ? "Reset to entity prompt" : "Reset to default"}
                </button>
                <button onClick={() => setEditing(null)}
                  className="text-xs text-[#667085] hover:text-[#344054]">Cancel</button>
              </div>
            </div>

            {/* Prominent banner explaining exactly what this prompt controls */}
            {(() => {
              const isEntity = editing.scope === "entity";
              const isGroup = editing.scope === "group";
              const entityLabel = entities.find((e) => String(e.id) === editing.resourceId)?.label ?? editing.resourceId ?? "";
              const groupLabel = sellers.find((s) => String(s.id) === editing.resourceId)?.name ?? editing.resourceId ?? "";
              if (isEntity) {
                return (
                  <div className="mb-4 rounded-lg border border-[#B2DDFF] bg-[#EFF4FF] px-3 py-2 text-xs text-[#004EEB]">
                    <span className="font-semibold">Entity default</span> — this prompt becomes the fallback for every group in <b>{entityLabel || "this entity"}</b>. Individual groups can still override it.
                  </div>
                );
              }
              if (isGroup) {
                return (
                  <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    <span className="font-semibold">Group override</span> — this prompt applies only to <b>{groupLabel || "this group"}</b> and overrides the entity default.
                  </div>
                );
              }
              return (
                <div className="mb-4 rounded-lg border border-[#EAECF0] bg-[#F9FAFB] px-3 py-2 text-xs text-[#667085]">
                  <span className="font-semibold">Your global default</span> — applies to every group you own, unless a specific entity or group overrides it.
                </div>
              );
            })()}

            <div className={`grid grid-cols-1 ${editing.scopeLocked ? "" : "md:grid-cols-2"} gap-3 mb-4`}>
              <div>
                <label className="block text-xs font-medium text-[#344054] mb-1">Name</label>
                <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  className="w-full border border-[#D0D5DD] rounded-lg px-3 py-2 text-sm" />
              </div>
              {!editing.scopeLocked && (
                <div>
                  <label className="block text-xs font-medium text-[#344054] mb-1">Applies to</label>
                  <div className="flex gap-2">
                    {(["entity", "group"] as const).map((s) => (
                      <button key={s} onClick={() => setEditing({ ...editing, scope: s, resourceId: null })}
                        className={`text-xs px-3 py-1.5 rounded-lg border flex-1 ${editing.scope === s
                          ? "border-[#004EEB] bg-[#EFF4FF] text-[#004EEB] font-semibold"
                          : "border-[#D0D5DD] text-[#667085] hover:bg-[#F9FAFB]"}`}>
                        {s === "entity" ? "Entity default" : "Group override"}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {!editing.scopeLocked && editing.scope === "entity" && (
              <select value={editing.resourceId ?? ""} onChange={(e) => setEditing({ ...editing, resourceId: e.target.value })}
                className="w-full border border-[#D0D5DD] rounded-lg px-3 py-2 text-sm mb-4">
                <option value="">Pick an entity…</option>
                {entities.map((e) => <option key={e.id} value={String(e.id)}>{e.label ?? e.slug}</option>)}
              </select>
            )}
            {!editing.scopeLocked && editing.scope === "group" && (
              <select value={editing.resourceId ?? ""} onChange={(e) => setEditing({ ...editing, resourceId: e.target.value })}
                className="w-full border border-[#D0D5DD] rounded-lg px-3 py-2 text-sm mb-4">
                <option value="">Pick a group…</option>
                {sellers.map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}
              </select>
            )}

            <div className="mb-4">
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-[#344054]">Prompt (edit freely)</label>
                <span className="text-[10px] text-[#98A2B3]">
                  {editing.raw.length.toLocaleString()} chars · {editing.raw.split("\n").length} lines
                </span>
              </div>
              <textarea
                value={editing.raw}
                onChange={(e) => setEditing({ ...editing, raw: e.target.value })}
                rows={26}
                spellCheck={false}
                className="w-full border border-[#D0D5DD] rounded-lg px-3 py-2.5 text-[12px] font-mono leading-relaxed text-[#101828] focus:outline-none focus:ring-2 focus:ring-[#004EEB]/30 resize-y"
              />
              <p className="text-[10px] text-[#98A2B3] mt-1">
                This is the full system prompt that will be sent to the LLM verbatim. Edit any part — instructions, categories, JSON schema — but do not remove the JSON output format if you want structured responses.
              </p>
            </div>

            <div className="flex gap-2 pt-3 border-t border-[#F2F4F7]">
              <button onClick={save} disabled={saving || !editing.raw.trim() || (editing.scope !== "user_default" && !editing.resourceId)}
                className="flex-1 bg-[#004EEB] hover:bg-[#155EEF] disabled:opacity-50 text-white text-sm font-semibold py-2 rounded-lg">
                {saving ? "Saving…" : editing.editingId ? "Save new version" : "Create prompt"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
