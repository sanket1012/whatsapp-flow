# Release Notes

## 2026-11-19 — Seller-group suggestions (shipment + sales order)

Branch: `stage`

### Summary
Documents shared in **seller WhatsApp groups** (entity type `marketplace-seller`) now get
suggestions, like buyer groups already do:

- **Shipment suggestion**: the buyer-group logic with the parties swapped.
- **Sales order (SO) suggestion**: a new weighted score against the seller's open SOs.

Both update automatically as documents arrive, documents are moved between clusters, and
the marketplace pushes shipments. **Buyer groups are unchanged.**

### What's new

#### Shipment suggestion for seller groups
Same scoring, tie-break and closed-status filter as buyer groups; only the settings differ.

| Setting | Buyer groups (unchanged) | Seller groups (new) |
|---|---|---|
| Candidate shipments | the group's buyer (`buyer_id_mp`) | the group's seller (`seller_id_mp`); a shipment without a seller id counts when its seller name matches |
| Name signal (0.15) | shipment's seller name in the documents | shipment's **buyer** name in the documents |
| Time window (shipment received) | 15 days before / 2 days after the first document | 15 days before / **7 days after** |
| "Fully tagged" (dropped as a candidate) | FULL_WEIGHBRIDGE + GOODS_DELIVERY_NOTE confirmed | **SELLER_INVOICE + SELLER_EWAY_BILL** confirmed |
| Formula | vehicle 0.60 + quantity 0.20 + name 0.15 + material 0.05, minimum 0.15 | same |

#### Sales order suggestion (seller groups only)
New module `agent/sales_order_matcher.py`.

- **Candidates:** the seller's SOs (`mp_sales_order.seller_id`) that are not closed
  (`CLOSED`, `REJECTED`, `CANCELLED`, `CANCELLATION_REQUESTED`, `COMPLETED`, `FULFILLED`,
  `DELIVERED`), created **10 days before → 1 day after** the cluster's first document.
- **Score** = `0.40 × buyer + 0.25 × material + 0.20 × quantity + 0.15 × drop location`

| Signal | SO data | Match |
|---|---|---|
| Buyer | `buyer_id` → `mp_recycler_details.party_id` → `stakeholders.customer_details.business_name` | fuzzy company-name match in the documents' text |
| Material | `mp_sales_order_items` → `item.name`, `item.hsn` | HSN code in the text, or material word overlap |
| Quantity | `mp_sales_order_items.quantity` | 1 at 0 % → 0 at 10 % difference; 0.5 when the document is smaller (one truck of several); 0 when larger |
| Drop location | `shipping_address_id` → `stakeholders.customer_address` | pincode in the text = 1, city only = 0.5 |

- **Decision:** best score below 0.40 → no SO suggestion; one best → that SO; tie → all
  tied SOs, the SO of the cluster's suggested shipment first, then the newest created
  before the documents.

### Where results are stored (no schema change)
| Result | Where |
|---|---|
| Shipment suggestion | `transactions.suggested_shipment_id` and marketplace `recommended_shipment_id` (as before) |
| SO suggestion | marketplace `mp_shipment_ocr_documents.recommended_sales_order_id` (existing column), JSON list, best pick first |
| Confidence | marketplace `recommendation_confidence`: the **shipment's** confidence when a shipment is suggested; the **SO's** confidence when only an SO is suggested; `NULL` when neither (buyer groups: shipment confidence, as before) |
| Why | `transactions.suggestion_signals`; seller clusters also get a `sales_order` section |

Rows a person has confirmed (`confirmed_shipment_id` set) are never changed.

### Unchanged
- **Buyer groups.** The shipment decision of every buyer-group cluster on stage
  (54 clusters, 40 in scope) was compared in a dry run before and after the change:
  identical, byte for byte.
- Problems in the SO step are caught and logged; they never affect the shipment suggestion.

### Files
| File | Change |
|---|---|
| `agent/shipment_matcher.py` | per-group-type settings (`_PROFILES`), seller-group shipment logic, SO hook, seller clusters re-scored on shipment push, `--group` option |
| `agent/sales_order_matcher.py` | new: SO candidates, scoring, writing `recommended_sales_order_id` |
| `tests/agent/test_seller_suggestions.py` | new: 28 unit tests (pure functions, no DB) |

### Deployment
- **No migration.** Restart the agent to load the code.
- Dry run (nothing written):
  `python agent/shipment_matcher.py --dry-run --group seller [--channel ID]`
  (`--group` defaults to `buyer`, the previous behaviour; `all` runs both.)
- Tests: `APP_ENV=stage python tests/agent/test_seller_suggestions.py`

### Access required
| Table | Stage | Prod |
|---|---|---|
| `marketplace.mp_sales_order`, `mp_sales_order_items`, `item`, `mp_recycler_details` | available | **SELECT needed** |
| `stakeholders.customer_details`, `stakeholders.customer_address` | available | **SELECT needed** for the marketplace DB user |

Without the stakeholders access, buyer names fall back to our `parties` and the shipments'
buyer names, and the drop-location signal is 0.

### Known limitations
- Weights and thresholds are starting values, not yet tuned on real outcomes (stage has
  too few confirmed seller documents). A prod back-test is planned.
- The 10-day SO window covers about 80 % of trucks on stage; later trucks of long SOs fall outside.
- Shipments are only candidates once the marketplace has pushed them to us
  (`POST /api/marketplace/shipment`); a pushed shipment without a seller id does not
  trigger a seller-cluster refresh (picked up at the cluster's next document).
- Clustering can merge two truck trips into one cluster (vehicle-number link without a
  time limit); one cluster gets one suggestion. Affects buyer and seller groups; separate fix.
- `recommendation_confidence` is one number per row: when both a shipment and an SO are
  suggested it shows the shipment's; the SO's own score is then only in
  `transactions.suggestion_signals.sales_order`.

### Open items
- Marketplace team: confirm the JSON-list format for `recommended_sales_order_id`;
  confirm `recommendation_confidence` showing the SO's score when only an SO is suggested;
  grant prod SELECT on the tables above;
  confirm every shipment create/update is pushed to us.
- Stage end-to-end test: a test seller group linked to a stage seller with fresh SOs
  (e.g. N R Lime Industries, 3764), then a real shipment push.
