"use client";
import { useState, useEffect } from "react";

interface Props {
  sellerId: string;
}

interface DocRow {
  timestamp: string;
  sender: string;
  filename: string;
  doc_type: string;
  summary: string | null;
  invoice_number: string | null;
  material: string | null;
  quantity_kg: number | null;
  rate_per_kg: number | null;
  total_amount: number | null;
  vehicle_number: string | null;
}

const DOC_TYPE_COLOR: Record<string, string> = {
  invoice:              "bg-emerald-100 text-emerald-700",
  ewb:                  "bg-blue-100 text-blue-700",
  e_way_bill:           "bg-blue-100 text-blue-700",
  weight_slip:          "bg-amber-100 text-amber-700",
  weighment_slip:       "bg-amber-100 text-amber-700",
  weighbridge_slip:     "bg-amber-100 text-amber-700",
  credit_note:          "bg-green-100 text-green-700",
  debit_note:           "bg-red-100 text-red-700",
  other:                "bg-gray-100 text-gray-500",
};

function docColor(docType: string): string {
  const key = docType?.toLowerCase().replace(/[^a-z_]/g, "_") ?? "other";
  return DOC_TYPE_COLOR[key] ?? "bg-gray-100 text-gray-500";
}

const PAGE_SIZE = 50;

export default function DocumentsPanel({ sellerId }: Props) {
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterType, setFilterType] = useState("all");
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);
  const [page, setPage] = useState(1);

  useEffect(() => {
    setLoading(true);
    fetch(`/email/api/documents?seller=${sellerId}`)
      .then((r) => r.ok ? r.json() : { documents: [] })
      .then((d) => setDocs(d.documents ?? []))
      .catch(() => setDocs([]))
      .finally(() => setLoading(false));
  }, [sellerId]);

  const docTypes = Array.from(new Set(docs.map((d) => d.doc_type).filter(Boolean))).sort();
  const filtered = filterType === "all" ? docs : docs.filter((d) => d.doc_type === filterType);
  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  const pageData = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  if (loading) {
    return (
      <div className="bg-white rounded-xl border border-gray-100 p-12 text-center text-gray-400">
        <div className="text-4xl mb-3 animate-pulse">📄</div>
        <p className="text-sm">Loading documents…</p>
      </div>
    );
  }

  if (docs.length === 0) {
    return (
      <div className="bg-white rounded-xl border border-gray-100 p-12 text-center text-gray-400">
        <div className="text-4xl mb-3">📄</div>
        <p className="text-sm">No documents extracted yet. Run a simulation to process chat files.</p>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
      <div className="px-5 py-4 border-b flex flex-wrap items-center gap-3">
        <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-widest flex-1">
          Extracted Documents
        </h3>
        <select
          value={filterType}
          onChange={(e) => { setFilterType(e.target.value); setPage(1); }}
          className="border border-gray-200 rounded-lg px-3 py-1.5 text-xs focus:outline-none"
        >
          <option value="all">All types</option>
          {docTypes.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <span className="text-xs text-gray-400">{filtered.length} documents</span>
      </div>

      <div className="divide-y divide-gray-50">
        {pageData.map((doc, i) => {
          const idx = (page - 1) * PAGE_SIZE + i;
          const isExpanded = expandedIdx === idx;
          return (
            <div key={idx} className="px-5 py-3">
              <div
                className="flex items-start justify-between gap-3 cursor-pointer"
                onClick={() => setExpandedIdx(isExpanded ? null : idx)}
              >
                <div className="flex items-center gap-3 flex-1 min-w-0">
                  <span className={`text-xs font-semibold px-2 py-0.5 rounded-full shrink-0 ${docColor(doc.doc_type)}`}>
                    {doc.doc_type === "other" ? "Other" : doc.doc_type ?? "?"}
                  </span>
                  <span className="text-xs text-gray-600 truncate">
                    {doc.summary || doc.filename || "—"}
                  </span>
                  {doc.doc_type === "other" && doc.filename && (
                    <span className="text-xs text-gray-400 font-mono truncate shrink-0 max-w-[160px]">
                      {doc.filename}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <span className="text-xs text-gray-400 whitespace-nowrap">
                    {doc.timestamp ? doc.timestamp.slice(0, 10) : "—"}
                  </span>
                  <span className="text-gray-300 text-xs">{isExpanded ? "▲" : "▼"}</span>
                </div>
              </div>

              {isExpanded && (
                <div className="mt-3 bg-gray-50 rounded-xl p-4">
                  <p className="text-xs font-semibold text-gray-400 mb-2 uppercase tracking-wide">Extracted Fields</p>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {[
                      { label: "Sender",         value: doc.sender },
                      { label: "File",           value: doc.filename },
                      { label: "Invoice #",      value: doc.invoice_number },
                      { label: "Material",       value: doc.material },
                      { label: "Quantity (kg)",  value: doc.quantity_kg },
                      { label: "Rate (INR/kg)",  value: doc.rate_per_kg },
                      { label: "Total Amount",   value: doc.total_amount },
                      { label: "Vehicle",        value: doc.vehicle_number },
                    ].filter((f) => f.value != null && f.value !== "").map(({ label, value }) => (
                      <div key={label} className="bg-white rounded-lg border border-gray-100 px-3 py-2">
                        <div className="text-xs text-gray-400">{label}</div>
                        <div className="text-xs font-semibold text-gray-700 mt-0.5 truncate">{String(value)}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-between px-5 py-3 border-t text-xs text-gray-500">
          <span>Page {page} of {totalPages} · {filtered.length} documents</span>
          <div className="flex gap-1">
            <button onClick={() => setPage(1)} disabled={page === 1}
              className="px-2 py-1 rounded border disabled:opacity-40 hover:bg-gray-50">«</button>
            <button onClick={() => setPage((p) => p - 1)} disabled={page === 1}
              className="px-2 py-1 rounded border disabled:opacity-40 hover:bg-gray-50">‹</button>
            <button onClick={() => setPage((p) => p + 1)} disabled={page === totalPages}
              className="px-2 py-1 rounded border disabled:opacity-40 hover:bg-gray-50">›</button>
            <button onClick={() => setPage(totalPages)} disabled={page === totalPages}
              className="px-2 py-1 rounded border disabled:opacity-40 hover:bg-gray-50">»</button>
          </div>
        </div>
      )}
    </div>
  );
}
