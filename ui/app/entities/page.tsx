"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

interface EntityType {
  id: number;
  slug: string;
  label: string;
  seller_count: number;
}

const ENTITY_ICONS: Record<string, string> = {
  "marketplace-seller":   "🏭",
  "marketplace-buyer":    "🛒",
  "marketplace-internal": "🏢",
  "marketplace-product":  "📦",
};

export default function EntitiesPage() {
  const router = useRouter();
  const [entities, setEntities] = useState<EntityType[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/entity-types")
      .then((r) => r.json())
      .then((data: EntityType[]) => { setEntities(data); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!newLabel.trim()) return;
    setCreating(true);
    setError(null);
    const res = await fetch("/api/entity-types", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: newLabel.trim() }),
    });
    if (res.ok) {
      const created: EntityType = await res.json();
      setEntities((prev) => [...prev, created]);
      setNewLabel("");
      setAdding(false);
    } else {
      const d = await res.json();
      setError(d.error ?? "Failed to create");
    }
    setCreating(false);
  }

  return (
    <div className="min-h-screen bg-[#F6F6F6] flex flex-col">
      {/* Header */}
      <div className="bg-white border-b border-[#EAECF0] px-5 h-[66px] flex items-center justify-between">
        <div>
          <span className="font-bold text-[#101828] text-base">ReFlow</span>
          <span className="text-[#667085] text-xs ml-2">· Powered by Acme Corp</span>
        </div>
        <button
          onClick={async () => { await fetch("/api/auth", { method: "DELETE" }); window.location.href = "/login"; }}
          className="text-xs text-[#667085] hover:text-[#344054] transition"
        >
          Sign out
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 flex flex-col items-center justify-center px-4 py-12">
        <div className="w-full max-w-lg">
          <div className="mb-8 text-center">
            <h1 className="text-2xl font-bold text-[#101828]">Select Entity</h1>
            <p className="text-sm text-[#667085] mt-1">Choose the entity you want to work with</p>
          </div>

          {loading ? (
            <div className="flex justify-center py-12">
              <div className="w-6 h-6 border-2 border-[#004EEB] border-t-transparent rounded-full animate-spin" />
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {entities.map((et) => (
                <button
                  key={et.id}
                  onClick={() => router.push(`/?entity=${et.slug}`)}
                  className="flex items-center gap-4 bg-white border border-[#EAECF0] hover:border-[#004EEB] hover:shadow-[0px_0px_0px_4px_rgba(0,78,235,0.08)] rounded-xl px-5 py-4 text-left transition-all group"
                >
                  <span className="text-2xl">{ENTITY_ICONS[et.slug] ?? "📁"}</span>
                  <div className="flex-1">
                    <div className="font-semibold text-[#101828] text-sm group-hover:text-[#004EEB] transition-colors">
                      {et.label}
                    </div>
                    <div className="text-xs text-[#667085] mt-0.5">
                      {et.seller_count} {et.seller_count === 1 ? "contact" : "contacts"}
                    </div>
                  </div>
                  <svg className="w-4 h-4 text-[#98A2B3] group-hover:text-[#004EEB] transition-colors" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                  </svg>
                </button>
              ))}

              {/* Add new entity */}
              {adding ? (
                <form onSubmit={handleCreate} className="bg-white border border-[#004EEB] rounded-xl px-5 py-4 flex flex-col gap-3">
                  <label className="text-xs font-medium text-[#344054]">New entity name</label>
                  <input
                    autoFocus
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    placeholder="e.g. Logistics Partner"
                    className="border border-[#D0D5DD] rounded-lg px-3 py-2 text-sm text-[#101828] placeholder:text-[#98A2B3] focus:outline-none focus:ring-2 focus:ring-[#004EEB]/30"
                  />
                  {error && <p className="text-xs text-[#DC2626]">{error}</p>}
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={creating || !newLabel.trim()}
                      className="flex-1 bg-[#004EEB] hover:bg-[#155EEF] disabled:opacity-50 text-white text-sm font-semibold py-2 rounded-lg transition-colors"
                    >
                      {creating ? "Creating…" : "Create"}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setAdding(false); setError(null); setNewLabel(""); }}
                      className="px-4 py-2 text-sm text-[#344054] border border-[#D0D5DD] rounded-lg hover:bg-[#F9FAFB] transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  onClick={() => setAdding(true)}
                  className="flex items-center gap-3 border border-dashed border-[#D0D5DD] hover:border-[#004EEB] rounded-xl px-5 py-4 text-sm text-[#667085] hover:text-[#004EEB] transition-colors"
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
