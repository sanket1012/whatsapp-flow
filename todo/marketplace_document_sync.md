# TODO — Marketplace document sync

The marketplace team has created a documents table on their side. We connect to
their database directly and fill our columns for every processed document.

## Final columns (their table)

file_url, file_name, file_size, mime_type, doc_type, ocr_fields, seller_id,
buyer_id, recommended_shipment_id, recommendation_confidence,
confirmed_shipment_id, mobile_number, sent_by, channel, sent_at

We fill 14 of the 15. `confirmed_shipment_id` is theirs: they set it after a
person reviews our recommendation. We never write it.

## Needed from the marketplace team

- [ ] DB connection details: host, port, database, user, table name
- [ ] Password, shared through a secure channel (not chat)
- [ ] INSERT + UPDATE permission on that table for our DB user

## Column mapping

| Their column | Our source | Status |
|---|---|---|
| file_url | `wa_event_documents.s3_url` | Ready |
| file_name | `wa_event_documents.filename` | Ready |
| file_size | `wa_event_documents.file_size` | Ready for new docs; older rows are empty |
| mime_type | `wa_event_documents.mimetype` | Ready |
| doc_type | `wa_event_documents.doc_type` | Ready |
| ocr_fields | Gemini `fields` JSON | Gap: full JSON is discarded today, only ~10 fields kept in columns |
| seller_id | `wa_events.seller_id` | Ready, assuming our IDs match theirs (DB was copied) |
| buyer_id | `marketplace_shipments.buyer_id_mp` | Mostly empty: only known when the doc matches a shipment they pushed |
| recommended_shipment_id | doc `sh_id`, else its transaction's `sh_id` | Ready |
| recommendation_confidence | nothing yet | Gap: linker records match type, not a 0–1 score |
| confirmed_shipment_id | — | Theirs, we don't write |
| mobile_number | sender on `wa_events` | Unverified: not yet confirmed we store the sender's phone |
| sent_by (seller_poc / buyer_poc) | `wa_events.actor_role` | Unverified: need to see real `actor_role` values |
| channel (whatsapp / email) | seller's entity type | Ready |
| sent_at | `wa_events.created_at` | Ready |

## To do

- [ ] Check real data for `mobile_number` and `actor_role` before building the sync
- [ ] Store the full Gemini `fields` JSON per document (for `ocr_fields`)
- [ ] Add `recommendation_confidence`. Proposed mapping:
  - shipment ID read from the document body: 0.95
  - shipment ID from the filename: 0.85
  - matched through vehicle or invoice number: 0.70
  - heuristic (material + recency): 0.40
  - no recommendation: empty
- [ ] Spot-check 2–3 seller IDs against their DB (sellers created after the copy may differ)
- [ ] Add their DB credentials to `config.yml`
- [ ] Build the sync: write a row after each document is processed, and update it when a document is re-extracted
- [ ] Decide how to avoid duplicate rows when a document is sent twice (their table has no source doc ID; options: unique index on `file_url`, or they add one)

---

# TODO — Redundancy cleanup (for the refactor)

## Drop now
- [ ] `wa_event_documents.pushed_at` + the outbound push API design — replaced by writing into the marketplace table directly
- [ ] `sellers.marketplace_seller_id` — not needed if our seller IDs match theirs (confirm first)

## Fix
- [ ] Linker ignores shipment IDs found in message text. The classifier puts them in `wa_events.metadata`, but `link_document` only reads `wa_event_documents.sh_id`. Use the message-text shipment ID as a fallback when the document has none.

## Clean up
- [ ] Document→transaction link is stored 3 times: `wa_event_documents.transaction_id` (source of truth), `transactions.documents` JSON, `wa_events.documents`. Stop writing the JSON copies.
- [ ] Every daily summary embeds a full snapshot of open actions (`summaries.pending_actions`, ~212 KB/day for Metal Team). Read actions from the `pending_actions` table instead.
- [ ] Two transaction builders: `link_document` (per document) and `_build_transactions_task` (batch catch-up). Remove the batch job once the per-document linker is proven.

## Refactor
- [ ] Transactions are read by two code paths: agent `get_transactions` (Python) and UI `getTransactionsForSeller` (TS). Keep one.
- [ ] `TransactionsPanel.tsx` has 3 identical copies (`ui/app/components`, `ui/app/whatsapp/components`, `ui/app/email/components`). Make it one shared component.
- [ ] `agent/storage.py` re-exports everything from `mysql_storage.py`; every new function must be added twice. Import from `mysql_storage` directly and delete the shim.
- [ ] Attachments stay in local `media_store/` after upload to S3, with no cleanup. Delete the local copy after a successful upload (or add a retention job).
- [ ] Downloaded document/data files sitting in the repo folder (media_store, message_cache, sellers*, backups, SQL dumps) — move out of the repo / confirm they're gitignored.
