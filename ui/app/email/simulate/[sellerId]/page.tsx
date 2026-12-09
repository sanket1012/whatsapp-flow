"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";

// ── Calendar date picker (valid days only) ─────────────────────────────────────

function CalendarPicker({
  validDays,
  selected,
  onSelect,
  disabled,
}: {
  validDays: string[];
  selected: string | null;
  onSelect: (date: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [viewYear, setViewYear] = useState<number | null>(null);
  const [viewMonth, setViewMonth] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const validSet = new Set(validDays);

  // Initialise view to the selected date (or last valid day)
  useEffect(() => {
    const anchor = selected ?? validDays[validDays.length - 1] ?? null;
    if (anchor) {
      const d = new Date(anchor);
      setViewYear(d.getUTCFullYear());
      setViewMonth(d.getUTCMonth());
    }
  }, [selected, validDays]);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  if (viewYear === null || viewMonth === null) return null;

  const monthNames = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

  // Build calendar grid for current month
  const firstDay = new Date(Date.UTC(viewYear, viewMonth, 1));
  const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate();
  const startOffset = firstDay.getUTCDay(); // 0=Sun

  const cells: (number | null)[] = [
    ...Array(startOffset).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);

  const prevMonth = () => {
    if (viewMonth === 0) { setViewYear(viewYear - 1); setViewMonth(11); }
    else setViewMonth(viewMonth - 1);
  };
  const nextMonth = () => {
    if (viewMonth === 11) { setViewYear(viewYear + 1); setViewMonth(0); }
    else setViewMonth(viewMonth + 1);
  };

  const isoDate = (day: number) =>
    `${viewYear}-${String(viewMonth + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

  const displayDate = selected
    ? new Date(selected + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    : "Select date";

  return (
    <div ref={ref} className="relative">
      <button
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[#D0D5DD] bg-white hover:bg-[#F9FAFB] text-sm font-medium text-[#101828] disabled:opacity-40 transition"
      >
        <svg className="w-4 h-4 text-[#667085]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
          <rect x="3" y="4" width="18" height="18" rx="2" />
          <path d="M16 2v4M8 2v4M3 10h18" />
        </svg>
        {displayDate}
        {validDays.length > 0 && (
          <span className="text-[10px] text-[#667085] ml-1">
            {selected ? `${validDays.indexOf(selected) + 1}/${validDays.length}` : `${validDays.length} days`}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute top-full left-0 mt-1 z-50 bg-white border border-[#EAECF0] rounded-xl shadow-lg p-3 w-64">
          {/* Month nav */}
          <div className="flex items-center justify-between mb-2">
            <button onClick={prevMonth} className="w-6 h-6 flex items-center justify-center rounded hover:bg-[#F9FAFB] text-[#667085]">‹</button>
            <span className="text-sm font-semibold text-[#101828]">{monthNames[viewMonth]} {viewYear}</span>
            <button onClick={nextMonth} className="w-6 h-6 flex items-center justify-center rounded hover:bg-[#F9FAFB] text-[#667085]">›</button>
          </div>

          {/* Day-of-week headers */}
          <div className="grid grid-cols-7 mb-1">
            {["Su","Mo","Tu","We","Th","Fr","Sa"].map((d) => (
              <div key={d} className="text-center text-[10px] text-[#98A2B3] font-medium py-0.5">{d}</div>
            ))}
          </div>

          {/* Day cells */}
          <div className="grid grid-cols-7 gap-y-0.5">
            {cells.map((day, i) => {
              if (!day) return <div key={i} />;
              const iso = isoDate(day);
              const isValid = validSet.has(iso);
              const isSelected = iso === selected;
              return (
                <button
                  key={iso}
                  disabled={!isValid}
                  onClick={() => { onSelect(iso); setOpen(false); }}
                  className={[
                    "w-8 h-8 mx-auto rounded-lg text-xs font-medium transition",
                    isSelected
                      ? "bg-[#004EEB] text-white"
                      : isValid
                        ? "text-[#101828] hover:bg-[#EEF4FF] hover:text-[#004EEB]"
                        : "text-[#D0D5DD] cursor-not-allowed",
                  ].join(" ")}
                >
                  {day}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Types ──────────────────────────────────────────────────────────────────────

interface SummaryBullet { text: string; type: string; }
interface PendingAction { id: string; type: string; description: string; material?: string; reference?: string; status: string; since: string; resolved_at?: string; resolved_reason?: string; resolved_by?: string; updated_at?: string; }
interface Stats {
  messages_today: number; listings_created_today: number;
  deals_finalized_today: number; documents_received_today: number; payment_claims_today: number;
}
interface Summary {
  generated_at: string; window: string;
  summary_bullets: SummaryBullet[]; pending_actions: PendingAction[]; stats: Stats;
}
interface Extraction {
  // WhatsApp flat format
  doc_type?: string;
  // Email nested format
  document_type?: string;
  fields?: Record<string, string | number | null>;
  summary?: string;
  // Shared
  invoice_number?: string; ewb_number?: string;
  vehicle_number?: string; sh_id?: string; material?: string;
  quantity_kg?: number; rate_per_kg?: number; total_amount?: number;
  date?: string; raw_text?: string; ocr_content?: string;
}
interface Attachment {
  filename: string; mimetype: string; local_path?: string; s3_url?: string;
  extraction?: Extraction;
}
interface Message {
  message_id: string; timestamp: string; sender: string;
  text: string; category: string; sub_category?: string; attachments: Attachment[];
  extracted_data?: Record<string, unknown>;
}
interface DocRecord {
  timestamp: string; sender: string; filename: string; local_path?: string; s3_url?: string; doc_type: string;
  summary: string; invoice_number?: string; material?: string;
  quantity_kg?: number; rate_per_kg?: number; total_amount?: number; vehicle_number?: string;
  mimetype?: string;
}
interface ReplayState { running: boolean; date: string | null; progress: number; total: number; error: string | null; skipped?: boolean; rolling_summary?: { summary_bullets: SummaryBullet[]; new_actions: unknown[]; resolved_action_ids?: unknown[]; } | null; }

// ── Constants ──────────────────────────────────────────────────────────────────

const CATEGORY_COLOR: Record<string, string> = {
  PRICE_NEGOTIATION:     "bg-blue-100 text-blue-800 border-blue-200",
  DEAL_FINALIZATION:     "bg-green-100 text-green-800 border-green-200",
  LISTING_CREATION:      "bg-purple-100 text-purple-800 border-purple-200",
  DOCUMENT_SHARING:      "bg-yellow-100 text-yellow-800 border-yellow-200",
  LOGISTICS_UPDATE:      "bg-orange-100 text-orange-800 border-orange-200",
  PAYMENT_CLAIMS:        "bg-red-100 text-red-800 border-red-200",
  APP_ISSUES:            "bg-pink-100 text-pink-800 border-pink-200",
  SHIPMENT_LOADED:       "bg-cyan-100 text-cyan-800 border-cyan-200",
  DOCUMENT_SUBMISSION:   "bg-yellow-100 text-yellow-800 border-yellow-200",
  DOCUMENT_REVIEW:       "bg-blue-100 text-blue-800 border-blue-200",
  DOCUMENT_ISSUE:        "bg-red-100 text-red-800 border-red-200",
  DOCUMENT_REJECTION:    "bg-red-200 text-red-900 border-red-300",
  DOCUMENT_RESUBMISSION: "bg-amber-100 text-amber-800 border-amber-200",
  DOCUMENT_APPROVAL:     "bg-green-100 text-green-800 border-green-200",
  PORTAL_UPLOAD:         "bg-teal-100 text-teal-800 border-teal-200",
  PORTAL_ERROR:          "bg-red-100 text-red-700 border-red-200",
  STATUS_UPDATE:         "bg-indigo-100 text-indigo-800 border-indigo-200",
  ESCALATION:            "bg-rose-100 text-rose-800 border-rose-200",
  ACTION_REQUEST:        "bg-orange-100 text-orange-800 border-orange-200",
  ACKNOWLEDGEMENT:       "bg-gray-100 text-gray-600 border-gray-200",
  WEIGHMENT_ISSUE:       "bg-orange-200 text-orange-900 border-orange-300",
  OTHER:                 "bg-gray-100 text-gray-600 border-gray-200",
};
const BULLET_COLOR: Record<string, string> = {
  document_received: "border-l-blue-500 bg-blue-50",
  listing_created:   "border-l-green-500 bg-green-50",
  deal_finalized:    "border-l-emerald-500 bg-emerald-50",
  payment_claim:     "border-l-purple-500 bg-purple-50",
  logistics_update:  "border-l-orange-500 bg-orange-50",
  margin_discussion: "border-l-yellow-500 bg-yellow-50",
  pending_action:    "border-l-orange-500 bg-orange-50",
  other:             "border-l-gray-300 bg-gray-50",
};
const ACTION_COLOR: Record<string, string> = {
  CREATE_LISTING:   "text-green-700",
  PROCESS_PAYMENT:  "text-purple-700",
  FOLLOW_UP:        "text-amber-700",
  RESOLVE_DISPUTE:  "text-red-700",
  REQUEST_DOCUMENT: "text-blue-700",
  VEHICLE_DISPATCH: "text-cyan-700",
};
const DOC_TYPE_COLOR: Record<string, string> = {
  invoice:      "border-l-blue-500",
  weight_slip:  "border-l-green-500",
  ewb:          "border-l-orange-500",
  credit_note:  "border-l-purple-500",
};

const ROLE_BG: Record<string, string> = {
  seller:    "bg-emerald-50 border-emerald-200",
  executive: "bg-indigo-50 border-indigo-200",
};
const ROLE_NAME: Record<string, string> = {
  seller:    "text-emerald-800",
  executive: "text-indigo-800",
};

// function fmtTs(ts: string)   { 
//   const date = ts.endsWith('Z') ? new Date(ts) : new Date(ts + 'Z');
//   return new Date(ts).toLocaleTimeString("en-IN",  { hour: "2-digit", minute: "2-digit"}); 
// }

function fmtDate(d: string)  { return new Date(d).toLocaleDateString("en-IN",   { day: "2-digit", month: "short", year: "numeric" }); }



function fmtTs(ts: string) {
  if (!ts) return "";

  // 1. Force the string into a format JS understands as UTC
  // We replace space with 'T' and ensure it ends with 'Z'
  let utcStr = ts.replace(" ", "T");
  if (!utcStr.endsWith("Z") && !utcStr.includes("+")) {
    utcStr += "Z";
  }

  const date = new Date(utcStr);

  // 2. Check if the date is actually valid
  if (isNaN(date.getTime())) return ts; 

  // 3. Convert to IST
  return date.toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: "Asia/Kolkata",
  });
}










function attFileUrl(att: Attachment, sellerId: string): string | null {
  if (att.s3_url) return att.s3_url;
  if (!att.local_path) return null;
  const filename = att.local_path.split("/").pop() ?? att.filename;
  return `/api/attachments/file?seller=${encodeURIComponent(sellerId)}&filename=${encodeURIComponent(filename)}`;
}

// ── Image/PDF Preview Modal ────────────────────────────────────────────────────

function PreviewModal({ url, mimetype, filename, onClose }: { url: string; mimetype: string; filename: string; onClose: () => void; }) {
  const isImage = mimetype.startsWith("image/");
  const isPdf   = mimetype === "application/pdf";
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div className="relative bg-white rounded-xl shadow-2xl max-w-4xl max-h-[90vh] overflow-hidden flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-[#EAECF0] bg-[#F9FAFB]">
          <span className="text-xs text-[#344054] font-medium truncate max-w-xs">{filename}</span>
          <div className="flex items-center gap-2 ml-4">
            <a href={url} target="_blank" rel="noreferrer" className="text-[10px] px-2 py-1 rounded border border-gray-200 text-gray-500 hover:text-gray-800 transition">↗ Open</a>
            <button onClick={onClose} className="text-gray-400 hover:text-gray-700 text-lg leading-none transition">×</button>
          </div>
        </div>
        <div className="overflow-auto flex-1 flex items-center justify-center p-4 bg-gray-50">
          {isImage && <img src={url} alt={filename} className="max-w-full max-h-[75vh] object-contain rounded shadow" />}
          {isPdf   && <iframe src={url} className="w-[800px] h-[75vh] rounded" title={filename} />}
          {!isImage && !isPdf && (
            <div className="text-center text-gray-400 py-10">
              <p className="text-4xl mb-3">📎</p>
              <p className="text-sm">{filename}</p>
              <a href={url} target="_blank" rel="noreferrer" className="mt-3 inline-block text-xs px-3 py-1.5 rounded border border-gray-300 text-gray-600 hover:border-gray-500 transition">Download</a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Extraction Info Modal ──────────────────────────────────────────────────────

const EXT_FIELDS: { key: keyof Extraction; label: string }[] = [
  { key: "doc_type",       label: "Doc Type"  },
  { key: "document_type",  label: "Doc Type"  },
  { key: "invoice_number", label: "Invoice #" },
  { key: "ewb_number",     label: "EWB #"     },
  { key: "sh_id",          label: "SH ID"     },
  { key: "vehicle_number", label: "Vehicle"   },
  { key: "material",       label: "Material"  },
  { key: "quantity_kg",    label: "Quantity"  },
  { key: "rate_per_kg",    label: "Rate"      },
  { key: "total_amount",   label: "Amount"    },
  { key: "date",           label: "Date"      },
  { key: "raw_text",       label: "Summary"   },
  { key: "summary",        label: "Summary"   },
];

function ExtractionModal({ extraction, filename, onClose }: { extraction: Extraction; filename: string; onClose: () => void }) {
  const [showOcr, setShowOcr] = useState(false);

  // Email-path: fields{} may hold all the extracted key-value pairs
  const nestedFields = extraction.fields ?? {};
  const nestedEntries = Object.entries(nestedFields).filter(([, v]) => v != null && v !== "");

  // Top-level fields, skip 'fields' and 'ocr_content' keys
  const skipKeys = new Set<string>(["fields", "ocr_content"]);
  if (extraction.doc_type) skipKeys.add("document_type");
  if (extraction.raw_text) skipKeys.add("summary");
  const filled = EXT_FIELDS.filter(f => !skipKeys.has(f.key) && extraction[f.key] != null && extraction[f.key] !== "");

  const hasAny = filled.length > 0 || nestedEntries.length > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-2xl w-96 max-h-[85vh] flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#EAECF0] bg-[#F9FAFB]">
          <div>
            <div className="text-xs font-semibold text-[#101828]">Extracted Data</div>
            <div className="text-[10px] text-[#667085] truncate max-w-[280px]">{filename}</div>
          </div>
          <button onClick={onClose} className="text-[#98A2B3] hover:text-[#344054] text-lg leading-none ml-3">×</button>
        </div>
        <div className="flex-1 overflow-y-auto p-4">
          {!hasAny ? (
            <p className="text-gray-400 text-xs text-center py-6">No structured data extracted</p>
          ) : (
            <div className="space-y-2">
              {filled.map(({ key, label }) => {
                let val = String(extraction[key]);
                if (key === "quantity_kg")  val = `${extraction[key]?.toLocaleString()} kg`;
                if (key === "rate_per_kg")  val = `₹${extraction[key]}/kg`;
                if (key === "total_amount") val = `₹${extraction[key]?.toLocaleString()}`;
                return (
                  <div key={key} className="flex gap-2 text-xs">
                    <span className="text-gray-400 w-20 flex-shrink-0">{label}</span>
                    <span className="text-gray-800 font-medium">{val}</span>
                  </div>
                );
              })}
              {nestedEntries.length > 0 && filled.length > 0 && (
                <div className="border-t border-gray-100 pt-2 mt-2" />
              )}
              {nestedEntries.map(([k, v]) => (
                <div key={k} className="flex gap-2 text-xs">
                  <span className="text-gray-400 w-20 flex-shrink-0 truncate">{k.replace(/_/g, " ")}</span>
                  <span className="text-gray-800 font-medium">{String(v)}</span>
                </div>
              ))}
            </div>
          )}
          {extraction.ocr_content && (
            <div className="mt-3">
              <button onClick={() => setShowOcr(!showOcr)} className="text-[10px] text-gray-400 hover:text-gray-600 transition">
                {showOcr ? "▾" : "▸"} Raw OCR
              </button>
              {showOcr && (
                <pre className="mt-2 text-[10px] text-gray-600 bg-gray-50 border border-gray-100 rounded-lg p-3 overflow-x-auto whitespace-pre-wrap leading-relaxed max-h-64 overflow-y-auto">
                  {extraction.ocr_content}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Attachment chip ────────────────────────────────────────────────────────────

function resolveDocTypeLabel(ext: Extraction | undefined): string | null {
  if (!ext) return null;
  return ext.doc_type || ext.document_type || null;
}

function hasExtractionData(ext: Extraction | undefined): boolean {
  if (!ext) return false;
  const { fields, ocr_content, ...rest } = ext;
  if (Object.values(rest).some(v => v != null && v !== "")) return true;
  if (fields && Object.values(fields).some(v => v != null && v !== "")) return true;
  return false;
}

const DOC_TYPE_LABEL_COLOR: Record<string, string> = {
  "Invoice":                    "bg-blue-100 text-blue-700",
  "Aggregator Invoice":         "bg-blue-100 text-blue-700",
  "Seller Invoice":             "bg-blue-100 text-blue-700",
  "Back Purchase Invoice":      "bg-indigo-100 text-indigo-700",
  "E-Way Bill":                 "bg-orange-100 text-orange-700",
  "Weighbridge Slip":           "bg-green-100 text-green-700",
  "Weighbridge Slip - Empty":   "bg-green-100 text-green-700",
  "Weighbridge Slip - Full":    "bg-emerald-100 text-emerald-700",
  "LR Copy":                    "bg-purple-100 text-purple-700",
  "Truck Photo":                "bg-gray-100 text-gray-600",
  "Truck Photo - Front":        "bg-gray-100 text-gray-600",
  "Truck Photo - Back":         "bg-gray-100 text-gray-600",
  "GST Document":               "bg-yellow-100 text-yellow-700",
};

function AttachmentChip({ att, sellerId }: { att: Attachment; sellerId: string }) {
  const [openPreview, setOpenPreview] = useState(false);
  const [openInfo,    setOpenInfo]    = useState(false);
  const url = attFileUrl(att, sellerId);
  const isImage = att.mimetype?.startsWith("image/");
  const icon = isImage ? "🖼" : att.mimetype === "application/pdf" ? "📄" : "📎";
  const hasExtraction = hasExtractionData(att.extraction);
  const docTypeLabel = resolveDocTypeLabel(att.extraction);
  const labelColor = docTypeLabel ? (DOC_TYPE_LABEL_COLOR[docTypeLabel] ?? "bg-gray-100 text-gray-600") : "";
  return (
    <>
      <div className="inline-flex items-center gap-0.5">
        {docTypeLabel && (
          <span className={`inline-flex items-center text-[9px] px-1.5 py-0.5 rounded-l font-semibold uppercase tracking-wide ${labelColor}`}>
            {docTypeLabel}
          </span>
        )}
        <button
          onClick={() => url && setOpenPreview(true)}
          disabled={!url}
          className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 border border-blue-100 bg-blue-50 text-blue-600 hover:bg-blue-100 disabled:opacity-40 disabled:cursor-default transition max-w-[130px] ${docTypeLabel ? "border-l-0" : "rounded-l"} ${hasExtraction ? "" : "rounded-r"}`}
          title={att.filename}
        >
          <span>{icon}</span>
          <span className="truncate">{att.filename}</span>
        </button>
        {hasExtraction && (
          <button
            onClick={() => setOpenInfo(true)}
            className="inline-flex items-center justify-center text-[10px] w-5 h-[22px] rounded-r border border-l-0 border-blue-100 bg-blue-50 text-blue-400 hover:bg-blue-100 hover:text-blue-700 transition"
            title="View extracted data"
          >ℹ</button>
        )}
      </div>
      {openPreview && url && <PreviewModal url={url} mimetype={att.mimetype} filename={att.filename} onClose={() => setOpenPreview(false)} />}
      {openInfo && att.extraction && <ExtractionModal extraction={att.extraction} filename={att.filename} onClose={() => setOpenInfo(false)} />}
    </>
  );
}

// ── Column wrapper ─────────────────────────────────────────────────────────────

function Col({ title, count, children, accent }: { title: string; count?: number; children: React.ReactNode; accent: string; }) {
  return (
    <div className="flex flex-col min-w-0 border border-[#EAECF0] rounded-xl overflow-hidden bg-white shadow-[0px_1px_2px_0px_rgba(16,24,40,0.05)] h-full">
      <div className="px-3 py-2 border-b border-[#EAECF0] flex items-center gap-2 bg-[#F9FAFB] flex-shrink-0">
        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${accent}`} />
        <span className="text-xs font-semibold text-[#475467] uppercase tracking-widest">{title}</span>
        {count !== undefined && <span className="ml-auto text-xs text-[#667085]">{count}</span>}
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-2 text-xs">{children}</div>
    </div>
  );
}

// ── Email text helpers ─────────────────────────────────────────────────────────

function parseEmailText(raw: string): { subject: string; body: string } {
  const lines = raw.split("\n");
  let subject = "";
  let bodyStart = 0;
  if (lines[0]?.startsWith("Subject:")) {
    subject = lines[0].replace(/^Subject:\s*/, "").trim();
    bodyStart = 1;
    if (lines[1]?.trim() === "") bodyStart = 2;
  }
  const joined = lines.slice(bodyStart).join("\n");
  const quoteHeaderMatch = joined.search(/\nOn [\s\S]{5,400}?wrote:/);
  const cutAt = quoteHeaderMatch !== -1 ? quoteHeaderMatch : joined.length;
  const trimmedBlock = joined.slice(0, cutAt);
  const bodyLines: string[] = [];
  for (const line of trimmedBlock.split("\n")) {
    if (line.trim().startsWith(">")) break;
    const low = line.trim().toLowerCase().replace(/\*/g, "");
    if (low === "--") break;
    if (/^(thanks|regards|best regards|warm regards|sincerely|cheers|yours truly|thankyou|thank you)(,|$)/.test(low)) break;
    // Acme Corp signature block: *M: / *W: / *[image: lines
    const bare = line.trim().replace(/^\*+/, "").trim();
    if (/^(m|w|e|t|ph|tel|phone|fax)\s*:/i.test(bare)) break;
    if (bare.startsWith("[image:")) break;
    bodyLines.push(line);
  }
  while (bodyLines.length && !bodyLines[bodyLines.length - 1].trim()) bodyLines.pop();
  return { subject, body: bodyLines.join("\n").trim() };
}

function parseMetadata(ed: unknown): Record<string, unknown> {
  if (!ed) return {};
  if (typeof ed === "string") { try { return JSON.parse(ed); } catch { return {}; } }
  return ed as Record<string, unknown>;
}

// ── Messages column ────────────────────────────────────────────────────────────

function MessageCard({ m, sellerId, senderRoles, msgByRfcId }: {
  m: Message; sellerId: string;
  senderRoles: Record<string, string>;
  msgByRfcId: Record<string, { sender: string; fullText: string }>;
}) {
  const [replyExpanded, setReplyExpanded] = useState(false);
  const role = senderRoles[m.sender];
  const roleBg   = ROLE_BG[role]   ?? "bg-gray-50 border-gray-100";
  const roleName = ROLE_NAME[role]  ?? "text-gray-700";
  const catCls = CATEGORY_COLOR[m.category] ?? CATEGORY_COLOR.OTHER;
  const { subject, body } = parseEmailText(m.text ?? "");
  const displayText = body || m.text;

  const meta = parseMetadata(m.extracted_data);
  const inReplyTo = meta.in_reply_to as string | undefined;
  const storedSnippet = meta.in_reply_to_snippet as string | undefined;
  const parent = inReplyTo ? msgByRfcId[inReplyTo] : undefined;
  const replyFullText = storedSnippet || parent?.fullText;
  const replySender = parent?.sender;

  return (
    <div className={`rounded-lg p-2 border ${roleBg}`}>
      <div className="flex items-center gap-1.5 mb-1 flex-wrap">
        <span className={`font-semibold text-[11px] ${roleName}`}>{m.sender}</span>
        <span className="text-gray-400 text-[10px]">{fmtTs(m.timestamp)}</span>
        <span className={`ml-auto text-[9px] px-1.5 py-0.5 rounded-full border font-medium ${catCls}`}>{m.category}</span>
        {m.sub_category && <span className="text-[9px] text-gray-400">· {m.sub_category}</span>}
      </div>
      {replyFullText && (
        <button
          onClick={() => setReplyExpanded(v => !v)}
          className="w-full text-left mb-1.5 pl-2 border-l-2 border-gray-300 bg-gray-50 hover:bg-gray-100 rounded-r py-1 pr-1.5 transition"
        >
          <div className="flex items-center gap-1 mb-0.5">
            <span className="text-[9px] text-gray-400">↩</span>
            {replySender && <span className="text-[9px] text-gray-500 font-medium">{replySender}</span>}
            <span className="text-[9px] text-gray-400 ml-auto">{replyExpanded ? "▴" : "▾"}</span>
          </div>
          {replyExpanded
            ? <p className="text-[9px] text-gray-500 whitespace-pre-wrap leading-relaxed">{replyFullText}</p>
            : <p className="text-[9px] text-gray-400 italic truncate">{replyFullText}</p>
          }
        </button>
      )}
      {subject && <p className="text-[10px] text-gray-400 mb-0.5 font-medium">{subject}</p>}
      {displayText && <p className="text-gray-700 leading-relaxed mb-1 whitespace-pre-wrap">{displayText}</p>}
      {m.attachments?.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-0.5">
          {m.attachments.map((att, i) => <AttachmentChip key={i} att={att} sellerId={sellerId} />)}
        </div>
      )}
    </div>
  );
}

function MessagesCol({ messages, sellerId, senderRoles = {} }: { messages: Message[]; sellerId: string; senderRoles?: Record<string, string> }) {
  const bottomRef = useRef<HTMLDivElement>(null);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages.length]);
  if (!messages.length) return <p className="text-gray-400 text-center py-6">No messages</p>;

  const msgByRfcId: Record<string, { sender: string; fullText: string }> = {};
  for (const m of messages) {
    const meta = parseMetadata(m.extracted_data);
    const rfcId = meta.rfc_message_id as string | undefined;
    if (rfcId) {
      const { body } = parseEmailText(m.text ?? "");
      msgByRfcId[rfcId] = { sender: m.sender.split("<")[0].trim() || m.sender, fullText: (body || m.text || "").trim() };
    }
  }

  return (
    <>
      {messages.map((m) => (
        <MessageCard key={m.message_id} m={m} sellerId={sellerId} senderRoles={senderRoles} msgByRfcId={msgByRfcId} />
      ))}
      <div ref={bottomRef} />
    </>
  );
}

// ── Documents column ───────────────────────────────────────────────────────────

function KV({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex gap-1.5">
      <span className="text-gray-400 w-14 flex-shrink-0">{k}</span>
      <span className="text-gray-700 font-mono">{v}</span>
    </div>
  );
}

function DocumentsCol({ docs, sellerId }: { docs: DocRecord[]; sellerId: string }) {
  if (!docs.length) return <p className="text-gray-400 text-center py-6">No documents</p>;
  return (
    <>
      {docs.map((d, i) => {
        const key = (d.doc_type ?? "").toLowerCase();
        const att: Attachment = {
          filename: d.filename, mimetype: d.mimetype ?? "application/octet-stream", local_path: d.local_path, s3_url: d.s3_url,
          extraction: {
            doc_type: d.doc_type, invoice_number: d.invoice_number, material: d.material,
            quantity_kg: d.quantity_kg, rate_per_kg: d.rate_per_kg, total_amount: d.total_amount,
            vehicle_number: d.vehicle_number,
          },
        };
        return (
          <div key={i} className={`rounded-lg p-2.5 border-l-2 border border-gray-100 bg-gray-50 ${DOC_TYPE_COLOR[key] ?? "border-gray-300"}`}>
            <div className="flex items-center gap-1.5 mb-1 flex-wrap">
              <span className="text-[10px] font-semibold text-gray-700 uppercase tracking-wide">{d.doc_type}</span>
              <span className="ml-auto text-gray-400 flex-shrink-0">{fmtTs(d.timestamp)}</span>
            </div>
            <div className="mb-1.5"><AttachmentChip att={att} sellerId={sellerId} /></div>
            {d.summary && <p className="text-gray-500 text-[10px] mb-1.5 leading-relaxed">{d.summary.slice(0, 100)}{d.summary.length > 100 ? "…" : ""}</p>}
            <div className="space-y-0.5">
              {d.invoice_number && <KV k="Invoice #" v={d.invoice_number} />}
              {d.material       && <KV k="Material"  v={d.material} />}
              {d.quantity_kg    && <KV k="Qty"        v={`${d.quantity_kg.toLocaleString()} kg`} />}
              {d.rate_per_kg    && <KV k="Rate"       v={`₹${d.rate_per_kg}/kg`} />}
              {d.total_amount   && <KV k="Amount"     v={`₹${d.total_amount.toLocaleString()}`} />}
              {d.vehicle_number && <KV k="Vehicle"    v={d.vehicle_number} />}
            </div>
          </div>
        );
      })}
    </>
  );
}

// ── Summary column ─────────────────────────────────────────────────────────────

function SummaryCol({ summary, generating, onGenerate, genProgress }: {
  summary: Summary | null;
  generating: boolean;
  onGenerate: () => void;
  genProgress: { progress: number; total: number; newActions: number; resolved: number } | null;
}) {
  const bullets = summary?.summary_bullets ?? [];
  return (
    <>
      <div className="flex justify-between items-center mb-1 gap-2">
        {generating && genProgress && genProgress.total > 0 ? (
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[10px] text-blue-400 animate-pulse">
              {genProgress.progress}/{genProgress.total} msgs…
            </span>
            {genProgress.newActions > 0 && (
              <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-orange-50 text-orange-600 border border-orange-100">
                +{genProgress.newActions} action{genProgress.newActions !== 1 ? "s" : ""}
              </span>
            )}
            {genProgress.resolved > 0 && (
              <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-600 border border-emerald-100">
                ✓ {genProgress.resolved} resolved
              </span>
            )}
          </div>
        ) : generating ? (
          <span className="text-[10px] text-blue-400 animate-pulse">Generating…</span>
        ) : null}
        <button
          onClick={onGenerate} disabled={generating}
          className="ml-auto text-[10px] px-2 py-1 rounded border border-gray-200 text-gray-500 hover:text-gray-800 hover:border-gray-400 disabled:opacity-40 transition flex-shrink-0"
        >
          {generating ? "⏳ Generating…" : summary ? "↺ Regenerate" : "✦ Generate"}
        </button>
      </div>
      {bullets.length ? (
        bullets.map((b, i) => (
          <div key={i} className={`rounded-lg p-2.5 border-l-2 border border-gray-100 ${BULLET_COLOR[b.type] ?? BULLET_COLOR.other}`}>
            {b.type && b.type !== "other" && (
              <span className="block text-[9px] font-semibold uppercase tracking-wide opacity-50 mb-0.5">
                {b.type.replace(/_/g, " ")}
              </span>
            )}
            <span className="text-gray-700 text-[11px] leading-relaxed">{b.text}</span>
          </div>
        ))
      ) : (
        <p className="text-gray-400 text-center py-6">
          {generating ? "Generating summary…" : summary ? "No highlights for this day" : "No summary yet — click Generate"}
        </p>
      )}
    </>
  );
}

// ── Actions column ─────────────────────────────────────────────────────────────

interface HistoryEvent { event: string; timestamp: string; description?: string; material?: string; reference?: string; reason?: string; }

const EVENT_ICON: Record<string, string>  = { created: "●", updated: "↻", resolved: "✓" };
const EVENT_COLOR: Record<string, string> = { created: "text-gray-500", updated: "text-blue-600", resolved: "text-emerald-600" };

function ActionHistory({ actionId, sellerId }: { actionId: string; sellerId: string }) {
  const [history, setHistory] = useState<HistoryEvent[] | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    fetch(`/email/api/actions/${actionId}/history?seller=${sellerId}`)
      .then((r) => r.ok ? r.json() : null)
      .then((d) => setHistory(d?.history ?? []))
      .catch(() => setHistory([]))
      .finally(() => setLoading(false));
  }, [actionId, sellerId]);
  if (loading) return <p className="text-gray-400 text-[10px] py-1 animate-pulse">Loading history…</p>;
  if (!history?.length) return <p className="text-gray-400 text-[10px] py-1">No history recorded</p>;
  return (
    <div className="mt-2 pl-2 border-l-2 border-gray-200 space-y-1.5">
      {history.map((h, i) => (
        <div key={i} className="relative pl-3">
          <span className={`absolute -left-[7px] top-0.5 text-[10px] ${EVENT_COLOR[h.event] ?? "text-gray-400"}`}>{EVENT_ICON[h.event] ?? "●"}</span>
          <div>
            <div className="flex items-center gap-1.5">
              <span className={`text-[10px] font-semibold uppercase ${EVENT_COLOR[h.event] ?? "text-gray-400"}`}>{h.event}</span>
              <span className="text-[9px] text-gray-400">{h.timestamp?.slice(0, 10)}</span>
            </div>
            {h.description && <p className="text-[10px] text-gray-600 leading-relaxed">{h.description}</p>}
            {h.reason && <p className="text-[10px] text-emerald-600">↳ {h.reason}</p>}
            {h.material && <span className="text-[9px] text-gray-400">{h.material}</span>}
            {h.reference && <span className="text-[9px] text-gray-400 ml-1">({h.reference})</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

function ActionCard({ action, sellerId }: { action: PendingAction; sellerId: string }) {
  const [expanded, setExpanded] = useState(false);
  const a = action;
  const isResolved = a.status === "resolved";
  return (
    <div className={`rounded-lg p-2.5 border ${isResolved ? "bg-emerald-50 border-emerald-100 opacity-70" : "bg-orange-50 border-orange-100"}`}>
      <div className="flex items-center gap-1.5 mb-1 flex-wrap">
        {isResolved && <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 font-semibold">✓ RESOLVED</span>}
        {!isResolved && a.updated_at && <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 font-semibold">↻ UPDATED</span>}
        <span className={`text-[${isResolved ? "10" : "11"}px] font-semibold ${isResolved ? "line-through " : ""}${isResolved ? (ACTION_COLOR[a.type] ?? "text-gray-400") : (ACTION_COLOR[a.type] ?? "text-orange-600")}`}>
          {a.type.replace(/_/g, " ")}
        </span>
        <span className="text-[9px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">since {a.since}</span>
      </div>
      <p className={`text-[11px] leading-relaxed ${isResolved ? "text-gray-400 line-through" : "text-gray-700"}`}>{a.description}</p>
      {a.material && <span className={`text-[10px] ${isResolved ? "text-gray-400 line-through" : "text-orange-600"}`}>{a.material}</span>}
      {a.reference && <span className="text-gray-400 text-[10px] ml-1">({a.reference})</span>}
      {isResolved && a.resolved_reason && <p className="text-emerald-600 text-[10px] mt-1">↳ {a.resolved_reason}</p>}
      <button
        onClick={() => setExpanded(!expanded)}
        className="mt-1.5 text-[10px] text-gray-400 hover:text-gray-600 transition flex items-center gap-1"
      >
        <span>{expanded ? "▾" : "▸"}</span>
        <span>Journey</span>
      </button>
      {expanded && <ActionHistory actionId={a.id} sellerId={sellerId} />}
    </div>
  );
}

function ActionsCol({ actions, sellerId }: { actions: PendingAction[]; sellerId: string }) {
  const open     = actions.filter((a) => a.status === "open");
  const resolved = actions.filter((a) => a.status === "resolved");
  if (!actions.length) return <p className="text-gray-400 text-center py-6">No actions</p>;
  return (
    <>
      {resolved.map((a) => <ActionCard key={a.id} action={a} sellerId={sellerId} />)}
      {open.map((a)     => <ActionCard key={a.id} action={a} sellerId={sellerId} />)}
    </>
  );
}

function Stat({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="text-center">
      <div className={`text-sm font-bold ${color}`}>{value}</div>
      <div className="text-[10px] text-gray-400 uppercase">{label}</div>
    </div>
  );
}

// ── Main ──────────────────────────────────────────────────────────────────────

export default function SimulatePage() {
  const { sellerId } = useParams<{ sellerId: string }>();

  const [messages,    setMessages]    = useState<Message[]>([]);
  const [docs,        setDocs]        = useState<DocRecord[]>([]);
  const [summary,     setSummary]     = useState<Summary | null>(null);
  const [actions,     setActions]     = useState<PendingAction[]>([]);
  const [days,        setDays]        = useState<string[]>([]);
  const [currentIdx,  setCurrentIdx]  = useState(-1);
  const [senderRoles, setSenderRoles] = useState<Record<string, string>>({});
  const [generating,  setGenerating]  = useState(false);
  const [genError,    setGenError]    = useState<string | null>(null);
  const [clearing,    setClearing]    = useState(false);
  const [sellerName,  setSellerName]  = useState<string>(sellerId);
  const [genProgress, setGenProgress] = useState<{ progress: number; total: number; newActions: number; resolved: number } | null>(null);
  const [categories,  setCategories]  = useState<{ name: string; description: string }[]>([]);
  const [categoriesSource, setCategoriesSource] = useState<string>("system_default");

  // Load effective classifier categories (walks group → entity → user_default → system)
  useEffect(() => {
    fetch(`/api/prompts/categories?seller=${sellerId}`)
      .then((r) => r.ok ? r.json() : { categories: [], source: "system_default" })
      .then((d) => { setCategories(d.categories ?? []); setCategoriesSource(d.source ?? "system_default"); })
      .catch(() => {});
  }, [sellerId]);

  const pollRef     = useRef<ReturnType<typeof setInterval> | null>(null);
  const currentDate = days[currentIdx] ?? null;

  // ── Fetch all data for a date (read-only, no replay trigger) ─────────────────

  const fetchDay = useCallback(async (date: string) => {
    try {
      const [mRes, dRes, sRes, aRes] = await Promise.all([
        fetch(`/email/api/messages?seller=${sellerId}&date=${date}&limit=500`),
        fetch(`/email/api/documents?seller=${sellerId}&date=${date}`),
        fetch(`/email/api/summary?seller=${sellerId}&date=${date}`),
        fetch(`/email/api/actions?seller=${sellerId}&date=${date}`),
      ]);
      if (mRes.ok) { const d = await mRes.json(); setMessages(d.messages ?? []); }
      if (dRes.ok) { const d = await dRes.json(); setDocs(d.documents ?? []); }
      if (sRes.ok) { const d = await sRes.json(); if (d.summary_bullets) setSummary(d); else setSummary(null); }
      if (aRes.ok) { const d = await aRes.json(); setActions(d.actions ?? []); }
    } catch { /* ignore */ }
  }, [sellerId]);

  // ── Clear all simulation data for this seller ────────────────────────────────

  const handleClear = useCallback(async () => {
    if (!confirm(`Clear all simulation data for ${sellerName}? This will delete summaries, actions, and processed days.`)) return;
    setClearing(true);
    try {
      await fetch(`/email/api/replay/data?seller=${sellerId}`, { method: "DELETE" });
      setMessages([]);
      setDocs([]);
      setSummary(null);
      setActions([]);
    } catch { /* ignore */ } finally {
      setClearing(false);
    }
  }, [sellerId, sellerName]);

  // ── Trigger summary generation for the current date ──────────────────────────

  const handleGenerate = useCallback(async () => {
    if (!currentDate) return;
    setGenerating(true);
    setGenError(null);
    try {
      await fetch(`/email/api/replay/day`, {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ seller: sellerId, date: currentDate, force: true }),
      });
      // Poll replay status; push rolling_summary to the UI as each batch lands
      pollRef.current = setInterval(async () => {
        try {
          const r = await fetch(`/email/api/replay/status?seller=${sellerId}`);
          if (!r.ok) return;
          const state: ReplayState = await r.json();

          // Live-update summary bullets and progress from rolling data
          if (state.rolling_summary?.summary_bullets?.length) {
            setSummary((prev) => ({
              generated_at: new Date().toISOString(),
              window: currentDate!,
              summary_bullets: state.rolling_summary!.summary_bullets,
              pending_actions: prev?.pending_actions ?? [],
              stats: prev?.stats ?? { messages_today: 0, listings_created_today: 0, deals_finalized_today: 0, documents_received_today: 0, payment_claims_today: 0 },
            }));
          }
          setGenProgress({
            progress: state.progress,
            total: state.total,
            newActions: state.rolling_summary?.new_actions?.length ?? 0,
            resolved: state.rolling_summary?.resolved_action_ids?.length ?? 0,
          });

          if (!state.running) {
            clearInterval(pollRef.current!);
            pollRef.current = null;
            setGenerating(false);
            setGenProgress(null);
            await fetchDay(currentDate);
          }
        } catch { /* ignore */ }
      }, 3000);
    } catch (e) {
      setGenError(String(e));
      setGenerating(false);
    }
  }, [currentDate, sellerId, fetchDay]);

  // ── Load seller name on mount ─────────────────────────────────────────────────

  useEffect(() => {
    fetch("/email/api/sellers?entity=marketplace-shipment")
      .then((r) => r.ok ? r.json() : null)
      .then((data: Array<{ id: number; name: string; seller_name?: string }> | null) => {
        const s = data?.find((s) => String(s.id) === sellerId);
        if (s) setSellerName(s.seller_name || s.name);
      })
      .catch(() => {});
  }, [sellerId]);

  // ── Load members on mount ─────────────────────────────────────────────────────

  useEffect(() => {
    fetch(`/email/api/members?seller=${sellerId}`)
      .then((r) => r.ok ? r.json() : null)
      .then((d) => {
        if (d?.members) {
          const map: Record<string, string> = {};
          for (const m of d.members) map[m.name] = m.role;
          setSenderRoles(map);
        }
      })
      .catch(() => {});
  }, [sellerId]);

  // ── Load days on mount ────────────────────────────────────────────────────────

  useEffect(() => {
    fetch(`/email/api/replay/days?seller=${sellerId}`)
      .then((r) => r.json())
      .then((d: { days?: string[] }) => {
        const loaded = d.days ?? [];
        setDays(loaded);
        if (loaded.length > 0) setCurrentIdx(loaded.length - 1);
      })
      .catch(() => {});
  }, [sellerId]);

  // ── Fetch data when date changes ──────────────────────────────────────────────

  useEffect(() => {
    if (!currentDate) return;
    setMessages([]);
    setDocs([]);
    setSummary(null);
    setActions([]);
    setGenProgress(null);
    fetchDay(currentDate);
  }, [currentDate, fetchDay]);

  // ── Cleanup poll on unmount ───────────────────────────────────────────────────

  useEffect(() => {
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, []);

  const goToDay = (idx: number) => {
    if (!days[idx]) return;
    setCurrentIdx(idx);
  };

  const goToDate = (date: string) => {
    const idx = days.indexOf(date);
    if (idx >= 0) setCurrentIdx(idx);
  };

  const stats = summary?.stats;

  return (
    <div className="h-screen flex flex-col bg-[#F6F6F6] text-[#101828] overflow-hidden">
      {/* ── Top Bar ── */}
      <div className="flex-shrink-0 border-b border-[#EAECF0] bg-white px-5 h-[66px] flex items-center gap-4 flex-wrap">
        <div className="flex items-center gap-3">
          <Link href="/email" className="text-[#667085] hover:text-[#344054] text-xs transition">← Dashboard</Link>
          <span className="text-[#EAECF0]">/</span>
          <span className="font-semibold text-[#101828] text-sm">{sellerName}</span>
        </div>

        {/* Day picker */}
        <div className="flex items-center gap-2">
          <CalendarPicker
            validDays={days}
            selected={currentDate}
            onSelect={goToDate}
            disabled={generating}
          />
          {genError && <span className="text-xs text-red-500 ml-2">⚠ {genError.slice(0, 40)}</span>}
        </div>

        <div className="ml-auto flex items-center gap-2">
          <button
            onClick={handleClear}
            disabled={clearing || generating}
            className="text-xs px-3 py-1.5 rounded-lg border border-red-200 text-red-600 hover:border-red-400 hover:bg-red-50 disabled:opacity-40 disabled:cursor-not-allowed font-medium transition"
          >
            {clearing ? "Clearing…" : "Clear Data"}
          </button>
        </div>
      </div>

      {/* ── Configured category tags (user's classifier config) ─────────── */}
      {categories.length > 0 && (
        <div className="flex-shrink-0 border-b border-[#EAECF0] bg-white px-5 py-2 flex items-center gap-2 flex-wrap">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-[#98A2B3] mr-1">
            Classifier tags
          </span>
          {categories.map((c) => {
            const cls = CATEGORY_COLOR[c.name] ?? "bg-gray-100 text-gray-700 border-gray-200";
            return (
              <span key={c.name}
                title={c.description || c.name}
                className={`text-[10px] font-medium px-1.5 py-0.5 rounded-full border ${cls}`}>
                {c.name}
              </span>
            );
          })}
          <span className="text-[10px] text-[#98A2B3] ml-auto">
            source: <span className="font-mono">{categoriesSource}</span>
          </span>
          <Link
            href={`/settings/prompts?scope=group&resource_id=${sellerId}&template=classifier`}
            className="text-[10px] font-semibold px-2 py-0.5 rounded-lg border border-[#B2DDFF] text-[#004EEB] hover:bg-[#EFF4FF] transition-colors"
          >⚙ Edit</Link>
        </div>
      )}

      {/* ── 3-Panel Layout ── */}
      <div className="flex-1 grid gap-2 p-2 min-h-0" style={{ gridTemplateColumns: "1fr 1fr" }}>
        {/* Left 50%: Messages | Summary + Documents */}
        <div className="grid gap-2 min-h-0" style={{ gridTemplateColumns: "1fr 1fr" }}>
          <Col title="Messages" count={messages.length} accent="bg-gray-400">
            <MessagesCol messages={messages} sellerId={sellerId} senderRoles={senderRoles} />
          </Col>
          <div className="grid gap-2 min-h-0" style={{ gridTemplateRows: "1fr 1fr" }}>
            <Col title="Summary" count={summary?.summary_bullets.length} accent="bg-emerald-500">
              <SummaryCol summary={summary} generating={generating} onGenerate={handleGenerate} genProgress={genProgress} />
            </Col>
            <Col title="Documents" count={docs.length} accent="bg-blue-500">
              <DocumentsCol docs={docs} sellerId={sellerId} />
            </Col>
          </div>
        </div>
        {/* Right 50%: Actions */}
        <Col title="Actions" count={actions.length} accent="bg-orange-500">
          <ActionsCol actions={actions} sellerId={sellerId} />
        </Col>
      </div>
    </div>
  );
}
