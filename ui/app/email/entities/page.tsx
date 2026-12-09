"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";

interface EntityType {
  id: number;
  slug: string;
  label: string;
  entity_type: string;
  seller_count: number;
  shipment_count: number | null;
}

const TYPE_META: Record<string, { label: string; icon: string; badgeCls: string }> = {
  EMAIL: {
    label: "Email",
    icon: "✉️",
    badgeCls: "bg-blue-50 text-blue-600 border-blue-200",
  },
  WHATSAPP_MESSAGE: {
    label: "WhatsApp",
    icon: "💬",
    badgeCls: "bg-green-50 text-green-600 border-green-200",
  },
};

interface GmailConnection { entity_type_id: number; email: string; }

export default function EntitiesPage() {
  const router = useRouter();
  const [entities, setEntities] = useState<EntityType[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newSlug, setNewSlug] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newEntityType, setNewEntityType] = useState<"EMAIL" | "WHATSAPP_MESSAGE">("EMAIL");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [gmailConns, setGmailConns] = useState<Record<number, string>>({}); // entity_type_id -> email
  const [flash, setFlash] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      // Load session (to know admin vs user) and entities in parallel.
      const [meRes, entRes, gmailRes] = await Promise.all([
        fetch("/api/auth"),
        fetch("/email/api/entity-types"),
        fetch("/api/gmail/status"),
      ]);
      const me = meRes.ok ? await meRes.json() : { user: null };
      setIsAdmin(!!me.user?.isAdmin);

      if (!entRes.ok) {
        const body = await entRes.json().catch(() => ({}));
        throw new Error(body.error ?? `Server error (${entRes.status})`);
      }
      const data: EntityType[] = await entRes.json();
      setEntities(Array.isArray(data) ? data : []);

      if (gmailRes.ok) {
        const g = await gmailRes.json() as { connections: GmailConnection[] };
        const map: Record<number, string> = {};
        for (const c of g.connections ?? []) map[c.entity_type_id] = c.email;
        setGmailConns(map);
      }
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Surface success/error from the OAuth callback via URL params (?gmail_connected=... or ?gmail_error=...)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ok = params.get("gmail_connected");
    const err = params.get("gmail_error");
    if (ok) setFlash({ kind: "ok", text: `Connected ${ok}` });
    else if (err) setFlash({ kind: "err", text: `Gmail connect failed: ${err}` });
    if (ok || err) {
      // Clean the URL so refresh doesn't repeat the flash
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  function handleSelect(et: EntityType) {
    if (et.entity_type === "WHATSAPP_MESSAGE") {
      localStorage.setItem("whatsapp_entity", et.slug);
      router.push(`/whatsapp?entity=${et.slug}`);
    } else {
      localStorage.setItem("email_entity", et.slug);
      router.push(`/email?entity=${et.slug}`);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    const slug = newSlug.trim();
    if (!slug) return;

    // Non-admins creating an EMAIL entity must connect Gmail — we send them
    // through OAuth, and the callback creates the entity + saves the token atomically.
    if (!isAdmin && newEntityType === "EMAIL") {
      const params = new URLSearchParams({
        slug,
        label: newLabel.trim() || slug,
        entity_type: "EMAIL",
      });
      window.location.href = `/api/gmail/connect?${params.toString()}`;
      return;
    }

    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch("/email/api/entity-types", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug,
          label: newLabel.trim() || slug,
          entity_type: newEntityType,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setCreateError(body.error ?? `Error ${res.status}`);
        return;
      }
      setEntities((prev) => [...prev, { ...body, entity_type: newEntityType }]);
      setNewSlug("");
      setNewLabel("");
      setNewEntityType("EMAIL");
      setAdding(false);
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  }

  function connectExistingEntity(entityId: number) {
    window.location.href = `/api/gmail/connect?entity_id=${entityId}`;
  }

  async function disconnectEntity(entityId: number) {
    if (!confirm("Disconnect Gmail from this entity?")) return;
    const res = await fetch("/api/gmail/disconnect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entity_type_id: entityId }),
    });
    if (res.ok) {
      setGmailConns((prev) => { const n = { ...prev }; delete n[entityId]; return n; });
    }
  }

  return (
    <div className="min-h-screen bg-[#F6F6F6] flex flex-col">

      {/* Header */}
      <header className="bg-white border-b border-[#EAECF0] px-6 h-[64px] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="font-bold text-[#101828] text-base">ReFlow</span>
          <span className="text-[#667085] text-xs">· Powered by Acme Corp</span>
        </div>
        <button
          onClick={async () => {
            await fetch("/email/api/auth", { method: "DELETE" }).catch(() => {});
            window.location.href = "/login";
          }}
          className="text-xs text-[#667085] hover:text-[#344054] border border-[#EAECF0] px-3 py-1.5 rounded-lg transition-colors"
        >
          Sign out
        </button>
      </header>

      {/* Body */}
      <div className="flex-1 flex flex-col items-center justify-center px-4 py-12">
        <div className="w-full max-w-md">

          <div className="text-center mb-8">
            <h1 className="text-2xl font-bold text-[#101828]">Select Entity</h1>
            <p className="text-sm text-[#667085] mt-1">Choose the entity type to work with</p>
          </div>

          {flash && (
            <div className={`mb-4 rounded-xl px-4 py-2.5 text-xs border ${flash.kind === "ok"
              ? "bg-emerald-50 border-emerald-200 text-emerald-700"
              : "bg-red-50 border-red-200 text-red-700"}`}>
              {flash.text}
            </div>
          )}

          {/* Loading */}
          {loading && (
            <div className="flex justify-center py-16">
              <div className="w-7 h-7 border-2 border-[#004EEB] border-t-transparent rounded-full animate-spin" />
            </div>
          )}

          {/* Error */}
          {!loading && loadError && (
            <div className="bg-white border border-red-200 rounded-xl p-5 flex flex-col gap-3">
              <div>
                <p className="text-sm font-semibold text-red-700">Failed to load entities</p>
                <p className="text-xs text-red-500 font-mono mt-1 break-all">{loadError}</p>
              </div>
              <button
                onClick={load}
                className="self-start text-xs font-semibold px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white transition-colors"
              >
                Retry
              </button>
            </div>
          )}

          {/* Entity list */}
          {!loading && !loadError && (
            <div className="flex flex-col gap-3">

              {entities.length === 0 && !adding && (
                <div className="bg-white border border-[#EAECF0] rounded-xl px-5 py-10 text-center">
                  <p className="text-sm text-[#667085]">No entities yet. Add one below.</p>
                </div>
              )}

              {entities.map((et) => {
                const meta = TYPE_META[et.entity_type] ?? {
                  label: et.entity_type,
                  icon: "📁",
                  badgeCls: "bg-gray-100 text-gray-500 border-gray-200",
                };
                const connectedEmail = gmailConns[et.id];
                const isEmailEntity = et.entity_type === "EMAIL";
                return (
                  <div
                    key={et.id}
                    className="bg-white border border-[#EAECF0] hover:border-[#004EEB] hover:shadow-[0_0_0_4px_rgba(0,78,235,0.08)] rounded-xl px-5 py-4 transition-all group"
                  >
                    <button
                      onClick={() => handleSelect(et)}
                      className="flex items-center gap-4 w-full text-left"
                    >
                      <span className="text-2xl select-none">{meta.icon}</span>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-sm text-[#101828] group-hover:text-[#004EEB] font-mono transition-colors truncate">
                            {et.label || et.slug}
                          </span>
                          <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded border shrink-0 ${meta.badgeCls}`}>
                            {meta.label}
                          </span>
                        </div>
                        <p className="text-xs text-[#98A2B3] mt-0.5 font-mono">{et.slug}</p>
                        <p className="text-xs text-[#667085] mt-0.5">
                          {et.shipment_count !== null
                            ? `${et.shipment_count} ${et.shipment_count === 1 ? "shipment" : "shipments"}`
                            : `${et.seller_count} ${et.seller_count === 1 ? "contact" : "contacts"}`}
                        </p>
                      </div>
                      <svg className="w-4 h-4 text-[#98A2B3] group-hover:text-[#004EEB] shrink-0 transition-colors" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                      </svg>
                    </button>

                    {/* Gmail connection row — only for EMAIL entities and only for non-admins.
                        Admin's existing global entities keep their legacy shared-mailbox behavior untouched. */}
                    {isEmailEntity && isAdmin === false && (
                      <div className="mt-3 pt-3 border-t border-[#F2F4F7] flex items-center gap-2 flex-wrap">
                        {connectedEmail ? (
                          <>
                            <span className="text-[10px] font-medium px-2 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                              ✉ {connectedEmail}
                            </span>
                            <button
                              onClick={() => connectExistingEntity(et.id)}
                              className="text-[10px] text-[#667085] hover:text-[#004EEB] font-medium ml-auto"
                            >
                              Re-connect
                            </button>
                            <button
                              onClick={() => disconnectEntity(et.id)}
                              className="text-[10px] text-red-500 hover:text-red-700 font-medium"
                            >
                              Disconnect
                            </button>
                          </>
                        ) : (
                          <>
                            <span className="text-[10px] text-amber-700 bg-amber-50 border border-amber-200 px-2 py-1 rounded-full">
                              No Gmail linked
                            </span>
                            <button
                              onClick={() => connectExistingEntity(et.id)}
                              className="ml-auto text-[11px] font-semibold px-3 py-1 rounded-lg bg-[#004EEB] hover:bg-[#155EEF] text-white transition-colors"
                            >
                              Connect Gmail
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Add form */}
              {adding ? (
                <form
                  onSubmit={handleCreate}
                  className="bg-white border border-[#004EEB] rounded-xl px-5 py-5 flex flex-col gap-4"
                >
                  <p className="text-sm font-semibold text-[#101828]">New Entity</p>

                  <div className="flex flex-col gap-1">
                    <label className="text-xs font-medium text-[#344054]">Slug <span className="text-red-500">*</span></label>
                    <input
                      autoFocus
                      value={newSlug}
                      onChange={(e) => setNewSlug(e.target.value)}
                      placeholder="e.g. marketplace-email"
                      className="border border-[#D0D5DD] rounded-lg px-3 py-2 text-sm font-mono text-[#101828] placeholder:text-[#98A2B3] focus:outline-none focus:ring-2 focus:ring-[#004EEB]/30"
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <label className="text-xs font-medium text-[#344054]">Display label</label>
                    <input
                      value={newLabel}
                      onChange={(e) => setNewLabel(e.target.value)}
                      placeholder="e.g. Marketplace Email (defaults to slug)"
                      className="border border-[#D0D5DD] rounded-lg px-3 py-2 text-sm text-[#101828] placeholder:text-[#98A2B3] focus:outline-none focus:ring-2 focus:ring-[#004EEB]/30"
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <label className="text-xs font-medium text-[#344054]">Entity type</label>
                    <div className="flex gap-2">
                      {(["EMAIL", "WHATSAPP_MESSAGE"] as const).map((t) => {
                        const m = TYPE_META[t];
                        return (
                          <button
                            key={t}
                            type="button"
                            onClick={() => setNewEntityType(t)}
                            className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-lg border text-sm font-medium transition-colors ${
                              newEntityType === t
                                ? "border-[#004EEB] bg-[#EFF4FF] text-[#004EEB]"
                                : "border-[#D0D5DD] text-[#667085] hover:bg-[#F9FAFB]"
                            }`}
                          >
                            <span>{m.icon}</span>
                            <span>{m.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {createError && (
                    <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{createError}</p>
                  )}

                  {!isAdmin && newEntityType === "EMAIL" && (
                    <p className="text-[11px] text-[#475467] bg-[#EFF4FF] border border-[#B2DDFF] rounded-lg px-3 py-2">
                      You'll be redirected to Google to grant Gmail read access. The entity is created only after you finish signing in.
                    </p>
                  )}

                  <div className="flex gap-2 pt-1">
                    <button
                      type="submit"
                      disabled={creating || !newSlug.trim()}
                      className="flex-1 bg-[#004EEB] hover:bg-[#155EEF] disabled:opacity-50 text-white text-sm font-semibold py-2 rounded-lg transition-colors"
                    >
                      {creating
                        ? "Creating…"
                        : (!isAdmin && newEntityType === "EMAIL")
                          ? "Continue to Gmail →"
                          : "Create entity"}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setAdding(false); setCreateError(null); setNewSlug(""); setNewLabel(""); setNewEntityType("EMAIL"); }}
                      className="px-4 py-2 text-sm text-[#344054] border border-[#D0D5DD] rounded-lg hover:bg-[#F9FAFB] transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  onClick={() => setAdding(true)}
                  className="flex items-center gap-3 border border-dashed border-[#D0D5DD] hover:border-[#004EEB] hover:text-[#004EEB] rounded-xl px-5 py-4 text-sm text-[#667085] transition-colors"
                >
                  <span className="text-xl leading-none">+</span>
                  Add new entity
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
