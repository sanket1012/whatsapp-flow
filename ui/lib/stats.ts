import { Message, Results, Transaction } from "./types";

// ── Category stats ──────────────────────────────────────────────────────────

export interface CategoryStat {
  category: string;
  count: number;
  pct: number;
  sub_categories: SubCategoryStat[];
}

export interface SubCategoryStat {
  sub_category: string;
  count: number;
  pct: number; // % within parent category
}

export function buildCategoryStats(results: Results): CategoryStat[] {
  const total = results.messages.length;
  const catMap: Record<string, Record<string, number>> = {};

  for (const msg of results.messages) {
    const cat = msg.category ?? "OTHER";
    const sub = msg.sub_category ?? "unknown";
    if (!catMap[cat]) catMap[cat] = {};
    catMap[cat][sub] = (catMap[cat][sub] ?? 0) + 1;
  }

  return Object.entries(catMap)
    .sort((a, b) => {
      const ta = Object.values(a[1]).reduce((s, n) => s + n, 0);
      const tb = Object.values(b[1]).reduce((s, n) => s + n, 0);
      return tb - ta;
    })
    .map(([cat, subs]) => {
      const catCount = Object.values(subs).reduce((s, n) => s + n, 0);
      return {
        category: cat,
        count: catCount,
        pct: Math.round((catCount / total) * 100),
        sub_categories: Object.entries(subs)
          .sort((a, b) => b[1] - a[1])
          .map(([sub, count]) => ({
            sub_category: sub,
            count,
            pct: Math.round((count / catCount) * 100),
          })),
      };
    });
}

// ── Material & Rate stats ────────────────────────────────────────────────────

export interface MaterialStat {
  material: string;
  deal_count: number;
  rates: number[];
  min_rate: number;
  max_rate: number;
  avg_rate: number;
  last_rate: number;
  last_date: string | null;
  total_qty_mt: number | null;
  sample_messages: Array<{ date: string | null; rate: number; qty: string | null; sender: string }>;
}

export function buildMaterialStats(results: Results): MaterialStat[] {
  const map: Record<string, MaterialStat> = {};

  // Track canonical name per normalized key (first seen wins)
  const canonicalName: Record<string, string> = {};

  for (const msg of results.messages) {
    const d = msg.extracted_data;
    if (!d?.material) continue;

    const raw = d.material.trim();
    const key = raw.toLowerCase();
    if (!canonicalName[key]) canonicalName[key] = raw; // first seen is canonical
    const mat = canonicalName[key];
    const rate = typeof d.price_per_unit === "number" ? d.price_per_unit : null;

    if (!map[mat]) {
      map[mat] = {
        material: mat,
        deal_count: 0,
        rates: [],
        min_rate: Infinity,
        max_rate: -Infinity,
        avg_rate: 0,
        last_rate: 0,
        last_date: null,
        total_qty_mt: null,
        sample_messages: [],
      };
    }

    const entry = map[mat];
    entry.deal_count++;

    if (rate !== null) {
      entry.rates.push(rate);
      if (rate < entry.min_rate) entry.min_rate = rate;
      if (rate > entry.max_rate) entry.max_rate = rate;
      entry.last_rate = rate;
      entry.last_date = msg.timestamp;
      if (entry.sample_messages.length < 5) {
        entry.sample_messages.push({
          date: msg.timestamp ? msg.timestamp.slice(0, 10) : null,
          rate,
          qty: d.quantity ?? null,
          sender: msg.sender,
        });
      }
    }

    if (d.quantity) {
      const qMatch = d.quantity.match(/(\d+(?:\.\d+)?)\s*mt/i);
      if (qMatch) {
        entry.total_qty_mt = (entry.total_qty_mt ?? 0) + parseFloat(qMatch[1]);
      }
    }
  }

  return Object.values(map)
    .map((e) => ({
      ...e,
      min_rate: e.min_rate === Infinity ? 0 : e.min_rate,
      max_rate: e.max_rate === -Infinity ? 0 : e.max_rate,
      avg_rate: e.rates.length > 0 ? Math.round(e.rates.reduce((s, r) => s + r, 0) / e.rates.length) : 0,
    }))
    .filter((e) => e.deal_count > 0)
    .sort((a, b) => b.deal_count - a.deal_count);
}

// ── Deal finalization stats ──────────────────────────────────────────────────

export interface Deal {
  id: number;
  date: string | null;
  sender: string;
  material: string | null;
  quantity: string | null;
  rate: number | null;
  notes: string | null;
  text: string;
}

export function buildDeals(results: Results): Deal[] {
  return results.messages
    .filter((m) => m.category === "DEAL_FINALIZATION")
    .map((m) => ({
      id: m.id,
      date: m.timestamp ? m.timestamp.slice(0, 10) : null,
      sender: m.sender,
      material: m.extracted_data?.material ?? null,
      quantity: m.extracted_data?.quantity ?? null,
      rate: m.extracted_data?.price_per_unit ?? null,
      notes: m.extracted_data?.notes ?? null,
      text: m.text,
    }))
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
}

// ── CSV generators ───────────────────────────────────────────────────────────

function csvRow(fields: (string | number | null | undefined)[]): string {
  return fields.map((f) => {
    const s = f == null ? "" : String(f);
    return s.includes(",") || s.includes('"') || s.includes("\n")
      ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(",");
}

export function exportCategoriesCSV(stats: CategoryStat[]): string {
  const lines = ["Category,Sub-category,Count,% of Category,% of Total"];
  const total = stats.reduce((s, c) => s + c.count, 0);
  for (const cat of stats) {
    for (const sub of cat.sub_categories) {
      lines.push(csvRow([
        cat.category, sub.sub_category, sub.count,
        `${sub.pct}%`, `${Math.round((sub.count / total) * 100)}%`,
      ]));
    }
  }
  return lines.join("\n");
}

export function exportMaterialsCSV(stats: MaterialStat[]): string {
  const lines = ["Material,Deal Count,Min Rate (INR),Max Rate (INR),Avg Rate (INR),Last Rate (INR),Last Date,Total Qty (MT)"];
  for (const m of stats) {
    lines.push(csvRow([
      m.material, m.deal_count,
      m.min_rate || "", m.max_rate || "", m.avg_rate || "",
      m.last_rate || "", m.last_date, m.total_qty_mt ?? "",
    ]));
  }
  return lines.join("\n");
}

export function exportDealsCSV(deals: Deal[]): string {
  const lines = ["Date,Sender,Material,Quantity,Rate (INR),Notes,Text"];
  for (const d of deals) {
    lines.push(csvRow([d.date, d.sender, d.material, d.quantity, d.rate, d.notes, d.text]));
  }
  return lines.join("\n");
}

export function exportMessagesCSV(messages: Message[]): string {
  const lines = ["ID,Timestamp,Sender,Category,Sub-category,Confidence,Text,Attachments"];
  for (const m of messages) {
    lines.push(csvRow([
      m.id, m.timestamp, m.sender, m.category, m.sub_category,
      m.confidence, m.text, m.attachments.join("; "),
    ]));
  }
  return lines.join("\n");
}

export function exportDocumentsCSV(messages: Message[]): string {
  // Collect all messages that have document_extraction
  const docs = messages.filter((m) => (m as any).document_extraction);

  // Gather all unique field keys across all documents (for dynamic columns)
  const allFieldKeys = Array.from(
    new Set(
      docs.flatMap((m) => Object.keys((m as any).document_extraction?.fields ?? {}))
    )
  ).sort();

  const header = csvRow([
    "ID", "Date", "Sender", "Attachment", "Document Type", "Summary",
    ...allFieldKeys,
  ]);

  const lines = [header];
  for (const m of docs) {
    const ext = (m as any).document_extraction;
    const fields = ext?.fields ?? {};
    lines.push(csvRow([
      m.id,
      m.timestamp ? m.timestamp.slice(0, 10) : "",
      m.sender,
      m.attachments?.[0] ?? "",
      ext?.document_type ?? "",
      ext?.summary ?? "",
      ...allFieldKeys.map((k) => fields[k] ?? ""),
    ]));
  }
  return lines.join("\n");
}

export function exportTransactionsCSV(transactions: Transaction[]): string {
  const lines = [
    "Transaction ID,Invoice #,Invoice Date,SH ID,Listing ID,Vehicle,Material,Qty Invoice (MT),Qty Actual (MT),Rate (INR),Invoice Amount (INR),Deductions (INR),Net Payable (INR),Status,Lifecycle Stage,Documents,Claims,LLM Summary",
  ];
  for (const t of transactions) {
    lines.push(csvRow([
      t.transaction_id,
      t.invoice_number,
      t.invoice_date,
      t.sh_id,
      t.listing_id,
      t.vehicle_number,
      t.material,
      t.quantity_mt,
      t.quantity_actual_mt,
      t.agreed_rate_inr,
      t.invoice_amount_inr,
      t.total_deductions_inr,
      t.net_payable_inr,
      t.status,
      t.lifecycle_stage,
      t.documents.length,
      t.claims.length,
      t.llm_summary,
    ]));
  }
  return lines.join("\n");
}
