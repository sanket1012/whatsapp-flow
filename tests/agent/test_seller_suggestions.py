"""Unit tests for the seller-group logic (pure functions, no DB). Run from the repo root: APP_ENV=stage python tests/agent/test_seller_suggestions.py"""
import sys
from datetime import datetime, timedelta
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "agent"))
import shipment_matcher as sm
import sales_order_matcher as so

IST = timedelta(hours=5, minutes=30)
first = datetime(2026, 11, 10, 6, 0)
ok = 0
def check(name, cond):
    global ok
    assert cond, name
    ok += 1; print("PASS", name)

# --- buyer profile is exactly the old constants
b = sm._PROFILES["marketplace-buyer"]
check("buyer window 15/2", b["before"] == timedelta(days=15) and b["after"] == timedelta(days=2))
check("buyer tags", b["required_tags"] == {"FULL_WEIGHBRIDGE", "GOODS_DELIVERY_NOTE"})
check("buyer party/name", (b["party_col"], b["name_field"], b["party_type"]) == ("buyer_id_mp", "seller_name", "buyer"))
s = sm._PROFILES["marketplace-seller"]
check("seller window 15/7", s["before"] == timedelta(days=15) and s["after"] == timedelta(days=7))
check("seller tags", s["required_tags"] == {"SELLER_INVOICE", "SELLER_EWAY_BILL"})

# --- seller shipment scoring: buyer name separates two otherwise equal shipments (plan 4.4)
cl = {"first_doc_at": first, "plates": set(), "qtys": [20000.0], "materials": sm._material_words("HMS Scrap"),
      "text_words": sm._words("Tax invoice Bill to PAWAN MOTORS PVT LTD HMS scrap 20 MT"), "name_field": "buyer_name"}
shp = lambda i, buyer: {"shipment_id": i, "buyer_name": buyer, "seller_name": "N R LIME INDUSTRIES", "vehicle_number": None,
                        "quantity_kg": 20000, "material": "HMS Scrap", "received_at": first + IST - timedelta(days=1)}
r = sm.score_cluster(cl, [shp("SH1001", "Pawan Motors"), shp("SH1002", "Seth Medicos")])
c = {x["shipment_id"]: x for x in r["signals"]["candidates"]}
check("seller: SH1001 wins via buyer name", r["shipment_ids"] == ["SH1001"] and r["confidence"] == 0.40)
check("seller: candidate key is buyer_name", "buyer_name" in c["SH1001"] and "seller_name" not in c["SH1001"])
check("seller: SH1002 scores 0.25", c["SH1002"]["score"] == 0.25)

# --- buyer scoring unchanged: name signal still seller_name when name_field absent
clb = dict(cl); clb.pop("name_field"); clb["text_words"] = sm._words("invoice N R LIME INDUSTRIES 20 MT HMS")
rb = sm.score_cluster(clb, [shp("SH1", "x")])
check("buyer: uses seller_name key", "seller_name" in rb["signals"]["candidates"][0] and rb["confidence"] == 0.40)

# --- same-company fallback
check("same company", sm._same_company("N R LIME INDUSTRIES PVT LTD", "M/S N.R. Lime Industries"))
check("different company", not sm._same_company("N R LIME INDUSTRIES", "Seth Medicos"))

# --- SO quantity signal
check("qty exact 1.0", so._quantity_signal([20000], 20000) == 1.0)
check("qty 1% -> 0.9", abs(so._quantity_signal([19800], 20000) - 0.9) < 1e-9)
check("qty one truck of several 0.5", so._quantity_signal([20000], 60000) == 0.5)
check("qty larger 0", so._quantity_signal([20000], 5000) == 0.0)
check("qty tonnes", so._quantity_signal([20000], 20) == 1.0)

# --- SO scoring, plan example 5.4
text = sm._words("Ship to Noida Aluminium Company Pvt Ltd B-29 Phase II Noida 201305 Aluminium scrap 19800 kg")
clso = {"first_doc_at": first, "qtys": [19800.0], "text_words": text, "materials": sm._material_words("Aluminium Scrap")}
mk = lambda i, buyer, item, qty, pin, city, days: {"so_id": i, "buyer_id": buyer, "created_date": first + IST - timedelta(days=days),
                                                    "quantity": qty, "item_names": {item}, "hsns": set(), "pincode": pin, "city": city}
sos = [mk("SO-1", 1, "Aluminium Scrap", 20000, "201305", "Noida", 7), mk("SO-2", 1, "Aluminium Scrap", 20000, "201305", "Noida", 11),
       mk("SO-3", 1, "Copper Scrap", 5000, "201305", "Noida", 3), mk("SO-4", 2, "Copper Scrap", 10000, "110001", "Delhi", 2)]
names = {1: "Noida Aluminium Company Pvt Ltd", 2: "Uttaranchal Cable and Conductors Pvt Ltd"}
for x in sos: x["buyer_name"] = names[x["buyer_id"]]
r = so.score_sales_orders(clso, sos)
sc = {x["sales_order_id"]: x["score"] for x in r["signals"]["candidates"]}
check("SO-1 = 0.98", sc["SO-1"] == 0.98)
check("SO-3 = 0.55", sc["SO-3"] == 0.55)
check("SO-4 = 0", sc["SO-4"] == 0.0)
check("tie -> both, newest-before first", r["sales_order_ids"] == ["SO-1", "SO-2"] and r["signals"]["result"] == "tie")
r2 = so.score_sales_orders(clso, sos, shipment_so_ids={"SO-2"})
check("tie-break: shipment's SO first", r2["sales_order_ids"] == ["SO-2", "SO-1"])
r3 = so.score_sales_orders(dict(clso, text_words=sm._words("weighbridge slip"), qtys=[]), sos)
check("below 0.40 -> no SO", r3["sales_order_ids"] == [] and r3["signals"]["result"] == "no_match")
check("no candidates", so.score_sales_orders(clso, [])["signals"]["result"] == "no_candidates")
# --- recommendation_confidence shown in the marketplace table
sc_ = sm._shown_confidence
check("shipment suggested -> shipment confidence", sc_({"shipment_ids": ["SH1"], "confidence": 0.4}, {"sales_order_ids": ["SO1"], "confidence": 1.0}) == 0.4)
check("only SO suggested -> SO confidence", sc_({"shipment_ids": [], "confidence": None}, {"sales_order_ids": ["SO1"], "confidence": 0.98}) == 0.98)
check("neither -> None", sc_({"shipment_ids": [], "confidence": None}, {"sales_order_ids": [], "confidence": None}) is None)
check("buyer (no SO) with shipment -> shipment confidence", sc_({"shipment_ids": ["SH1"], "confidence": 0.97}, None) == 0.97)
check("buyer (no SO) without shipment -> None", sc_({"shipment_ids": [], "confidence": None}, None) is None)
print(f"\nALL {ok} TESTS PASSED")
