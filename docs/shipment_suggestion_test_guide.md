# Shipment suggestion — flow (stage, buyer groups)

1. **Shipment created** in the marketplace → sent to our shipment API with `buyer_id`
   (= stakeholders `customer_details.id`), seller name, vehicle number and quantity.
2. **Buyer shares documents** (weighbridge slip, invoice, GRN, …) in their WhatsApp group.
   The group must be connected on Connect Channel and linked to that buyer (stage lists only
   stage businesses).
3. **We read the documents** (OCR) and group the ones for the same truck into one cluster.
4. **We score the cluster against each of the buyer's shipments** — vehicle number 0.60,
   weight 0.20, seller name 0.15, material 0.05 (fuzzy, so OCR typos still count) — and suggest
   the highest score if it is at least 0.15 (README §8.3).
5. **Result** appears in `mp_shipment_ocr_documents` → `recommended_shipment_id` +
   `recommendation_confidence`, on every document of that cluster.

Documents first or shipment first — either order works; the suggestion updates within seconds.
Confirmed rows are never changed.
