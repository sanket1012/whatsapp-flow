export type Category =
  | "PRICE_NEGOTIATION"
  | "DEAL_FINALIZATION"
  | "LISTING_CREATION"
  | "LISTING_APPROVAL"
  | "DOCUMENT_SHARING"
  | "DOCUMENT_REQUEST"
  | "LOGISTICS_UPDATE"
  | "PAYMENT_CLAIMS"
  | "APP_ISSUES"
  | "SHIPMENT_LOADED"
  | "DOCUMENT_SUBMISSION"
  | "DOCUMENT_REVIEW"
  | "DOCUMENT_ISSUE"
  | "DOCUMENT_REJECTION"
  | "DOCUMENT_RESUBMISSION"
  | "DOCUMENT_APPROVAL"
  | "PORTAL_UPLOAD"
  | "STATUS_UPDATE"
  | "ESCALATION"
  | "ACTION_REQUEST"
  | "ACKNOWLEDGEMENT"
  | "OTHER";

export const CATEGORY_COLORS: Record<Category, string> = {
  PRICE_NEGOTIATION:     "bg-blue-100 text-blue-800",
  DEAL_FINALIZATION:     "bg-green-100 text-green-800",
  LISTING_CREATION:      "bg-purple-100 text-purple-800",
  LISTING_APPROVAL:      "bg-indigo-100 text-indigo-800",
  DOCUMENT_SHARING:      "bg-yellow-100 text-yellow-800",
  DOCUMENT_REQUEST:      "bg-amber-100 text-amber-800",
  LOGISTICS_UPDATE:      "bg-orange-100 text-orange-800",
  PAYMENT_CLAIMS:        "bg-red-100 text-red-800",
  APP_ISSUES:            "bg-pink-100 text-pink-800",
  SHIPMENT_LOADED:       "bg-teal-100 text-teal-800",
  DOCUMENT_SUBMISSION:   "bg-sky-100 text-sky-800",
  DOCUMENT_REVIEW:       "bg-violet-100 text-violet-800",
  DOCUMENT_ISSUE:        "bg-rose-100 text-rose-800",
  DOCUMENT_REJECTION:    "bg-red-100 text-red-800",
  DOCUMENT_RESUBMISSION: "bg-amber-100 text-amber-800",
  DOCUMENT_APPROVAL:     "bg-emerald-100 text-emerald-800",
  PORTAL_UPLOAD:         "bg-cyan-100 text-cyan-800",
  STATUS_UPDATE:         "bg-lime-100 text-lime-800",
  ESCALATION:            "bg-orange-100 text-orange-800",
  ACTION_REQUEST:        "bg-indigo-100 text-indigo-800",
  ACKNOWLEDGEMENT:       "bg-slate-100 text-slate-700",
  OTHER:                 "bg-gray-100 text-gray-600",
};

export const CATEGORY_BAR_COLORS: Record<Category, string> = {
  PRICE_NEGOTIATION:     "bg-blue-500",
  DEAL_FINALIZATION:     "bg-green-500",
  LISTING_CREATION:      "bg-purple-500",
  LISTING_APPROVAL:      "bg-indigo-500",
  DOCUMENT_SHARING:      "bg-yellow-500",
  DOCUMENT_REQUEST:      "bg-amber-500",
  LOGISTICS_UPDATE:      "bg-orange-500",
  PAYMENT_CLAIMS:        "bg-red-500",
  APP_ISSUES:            "bg-pink-500",
  SHIPMENT_LOADED:       "bg-teal-500",
  DOCUMENT_SUBMISSION:   "bg-sky-500",
  DOCUMENT_REVIEW:       "bg-violet-500",
  DOCUMENT_ISSUE:        "bg-rose-500",
  DOCUMENT_REJECTION:    "bg-red-600",
  DOCUMENT_RESUBMISSION: "bg-amber-600",
  DOCUMENT_APPROVAL:     "bg-emerald-500",
  PORTAL_UPLOAD:         "bg-cyan-500",
  STATUS_UPDATE:         "bg-lime-500",
  ESCALATION:            "bg-orange-600",
  ACTION_REQUEST:        "bg-indigo-600",
  ACKNOWLEDGEMENT:       "bg-slate-400",
  OTHER:                 "bg-gray-400",
};

export interface ExtractedData {
  price_per_unit?: number | null;
  quantity?: string | null;
  material?: string | null;
  shipment_id?: string | null;
  document_type?: string | null;
  document_types?: string[] | null;
  vehicle_number?: string | null;
  weight_kg?: number | null;
  claim_amount_inr?: number | null;
  notes?: string | null;
}

export interface Message {
  id: number;
  timestamp: string | null;
  sender: string;
  text: string;
  attachments: string[];
  is_system: boolean;
  is_deleted: boolean;
  category: Category;
  sub_category: string | null;
  confidence: "high" | "medium" | "low";
  extracted_data: ExtractedData;
}

export interface ResultsMetadata {
  source_file: string;
  group_name: string;
  total_messages: number;
  date_range: { from: string | null; to: string | null };
  category_counts: Record<string, number>;
  sub_category_counts: Record<string, number>;
  generated_at: string;
}

export interface Results {
  metadata: ResultsMetadata;
  messages: Message[];
}

// ── Transaction types ────────────────────────────────────────────────────────

export type TransactionStatus = "active" | "completed" | "disputed" | "cancelled";

export type LifecycleStage =
  | "negotiating"
  | "deal_confirmed"
  | "listing_created"
  | "in_transit"
  | "delivered"
  | "documents_received"
  | "payment_released";

export interface TimelineEvent {
  event_type: string;
  message_id: number;
  timestamp: string | null;
  description: string;
  category: string;
  sub_category: string | null;
}

export interface TransactionDocument {
  id: number;
  message_id: number;
  timestamp: string | null;
  document_type: string;
  filename: string;
  shipment_id: string | null;
  document_extraction?: Record<string, unknown> | null;
}

export interface TransactionClaim {
  message_id: number;
  timestamp: string | null;
  claim_type: string;
  amount_inr: number | null;
  description: string;
  status: "open" | "settled" | "disputed";
}

export interface Transaction {
  transaction_id: string;
  transaction_category: "scrap" | "bags" | "back_purchase" | "undefined";
  // Invoice-based fields (new document-driven schema)
  invoice_number: string | null;
  invoice_date: string | null;
  sh_id: string | null;
  sh_ids: string[];
  listing_id: string | null;
  vehicle_number: string | null;
  vehicle_numbers: string[];
  material: string | null;
  material_normalized: string | null;
  quantity_mt: number | null;
  quantity_actual_mt: number | null;
  agreed_rate_inr: number | null;
  invoice_amount_inr: number | null;
  total_deductions_inr: number | null;
  net_payable_inr: number | null;
  total_value_inr: number | null;
  status: TransactionStatus;
  lifecycle_stage: LifecycleStage;
  llm_summary: string | null;
  grouping_signals: {
    vehicle: string | null;
    eway_bill: string | null;
    sh_id: string | null;
    invoice_number: string | null;
  };
  timeline: TimelineEvent[];
  documents: TransactionDocument[];
  claims: TransactionClaim[];
  message_ids: number[];
}

export interface TransactionsMetadata {
  seller_id: number;
  generated_at: string;
  total_transactions: number;
  by_status: Partial<Record<TransactionStatus, number>>;
  by_stage: Partial<Record<LifecycleStage, number>>;
  by_category?: Partial<Record<"scrap" | "bags" | "back_purchase" | "undefined", number>>;
  total_value_inr: number | null;
}

export interface TransactionsResult {
  metadata: TransactionsMetadata;
  transactions: Transaction[];
}

export interface TransactionProgress {
  status: "idle" | "running" | "completed" | "error";
  total: number;
  processed: number;
  errors: number;
  running: boolean;
  current?: string;
}

export interface BatchPreviewMessage {
  id: number;
  sender: string;
  text: string;
  attachments: number;
}

export interface Progress {
  status: "running" | "completed" | "error" | "idle";
  phase: string;
  total_messages: number;
  total_batches: number;
  completed_batches: number;
  classified_messages: number;
  ocr_total: number;
  ocr_done: number;
  error: string | null;
  current_batch_preview: BatchPreviewMessage[];
}
