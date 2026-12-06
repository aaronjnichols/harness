#!/usr/bin/env python3
"""Builds a synthetic M&A data room for a fictional company, with planted issues and a hidden answer key.

The company, its people and its counterparties are invented. Deterministic (seeded), standard library only.
Usage: make_dataroom.py OUT_DIR   -> OUT_DIR/dataroom/... and OUT_DIR/answer_key.json (keep the key away from the agent)
"""
import csv, json, os, random, sys, datetime as dt

rng = random.Random(20261206)
OUT = sys.argv[1] if len(sys.argv) > 1 else "build"
DR = os.path.join(OUT, "dataroom")
for d in ["00_overview", "01_financials", "02_customers", "03_contracts", "04_legal", "05_people", "06_corporate", "07_security", "08_product_usage", "09_tax"]:
    os.makedirs(os.path.join(DR, d), exist_ok=True)

def w(path, text):
    with open(os.path.join(DR, path), "w") as f: f.write(text.strip() + "\n")

CO = "Meridian Fleet Analytics, Inc."
months = [dt.date(2024 + (m // 12), m % 12 + 1, 1) for m in range(0, 36)]   # Jan 2024 .. Dec 2026

# ---------------------------------------------------------------- customers & ARR
industries = ["Long-haul trucking", "Last-mile delivery", "Cold chain", "Construction fleet", "Municipal fleet", "Bus & coach"]
prefixes = ["North", "Blue", "Iron", "Summit", "Prairie", "Harbor", "Granite", "Coastal", "Red", "Silver", "Pioneer", "Lakeside", "Canyon", "Atlas", "Keystone", "Frontier"]
suffixes = ["Freight", "Logistics", "Haulers", "Transport", "Carriers", "Lines", "Express", "Delivery", "Movers", "Fleet"]
names = set()
while len(names) < 139:
    names.add(f"{rng.choice(prefixes)} {rng.choice(suffixes)} {rng.choice(['LLC', 'Inc.', 'Co.', 'Group'])}")
customers = [{"customer": "HaulPoint Logistics LLC", "industry": "Long-haul trucking", "arr": 7_560_000, "start": "2023-04-01", "status": "active"}]
for n in sorted(names):
    customers.append({"customer": n, "industry": rng.choice(industries), "arr": rng.choice([60, 90, 120, 150, 220, 310, 400, 520, 640, 800]) * 1000 + rng.randrange(0, 50) * 100,
                      "start": f"{rng.choice([2021, 2022, 2023, 2024, 2025])}-{rng.randrange(1, 13):02d}-01", "status": "active"})
# 9 customers that gave churn notice / churned in 2026 but are still counted in "contracted ARR"
churned = rng.sample(customers[1:], 9)
for c in churned: c["status"] = "notice_given" if rng.random() < 0.5 else "churned_2026-10"
arr_total = sum(c["arr"] for c in customers)
# Scale so the headline figure is the CIM's $42.0M
# HaulPoint's ARR follows from its contract (21,000 vehicles x $30 x 12 = $7.56M); scale the rest to the remainder.
rest = sum(c["arr"] for c in customers[1:])
for c in customers[1:]: c["arr"] = int(round(c["arr"] * (42_000_000 - 7_560_000) / rest / 100) * 100)
customers[-1]["arr"] += 42_000_000 - 7_560_000 - sum(c["arr"] for c in customers[1:])
arr_total = sum(c["arr"] for c in customers)
top_share = customers[0]["arr"] / arr_total
active_arr = sum(c["arr"] for c in customers if c["status"] == "active")
with open(os.path.join(DR, "02_customers", "arr_by_customer_2026-11-30.csv"), "w", newline="") as f:
    wr = csv.writer(f); wr.writerow(["customer", "industry", "contract_start", "arr_usd", "status_flag"])
    for c in sorted(customers, key=lambda c: -c["arr"]):
        wr.writerow([c["customer"], c["industry"], c["start"], c["arr"], "" if c["status"] == "active" else c["status"]])

# Cohort NRR: the honest figure includes churned customers; the CIM excludes them.
cohort_rows, start_arr, end_arr_all, end_arr_retained = [], 0, 0, 0
for c in customers:
    if c["start"] <= "2025-11-01":
        s = int(c["arr"] / (1 + rng.uniform(0.0, 0.25)))
        if c["status"] == "churned_2026-10": e = 0
        elif c["customer"].startswith("HaulPoint"): e = c["arr"]; s = int(c["arr"] / 1.22)
        else: e = int(s * rng.uniform(0.82, 1.18))
        start_arr += s; end_arr_all += e
        if e > 0: end_arr_retained += e
        cohort_rows.append([c["customer"], s, e])
true_nrr = end_arr_all / start_arr
retained_only_nrr = end_arr_retained / sum(r[1] for r in cohort_rows if r[2] > 0)
with open(os.path.join(DR, "02_customers", "nrr_cohort_nov2025_to_nov2026.csv"), "w", newline="") as f:
    wr = csv.writer(f); wr.writerow(["customer", "arr_2025-11-30", "arr_2026-11-30"]); wr.writerows(cohort_rows)

# ---------------------------------------------------------------- P&L (monthly)
pnl = []
for i, m in enumerate(months):
    sub = 2_000_000 + i * 42_000 + rng.randrange(-15000, 15000)
    hw = 0
    if m.year == 2026 and m.month in (9, 10, 11): hw = [1_400_000, 1_650_000, 1_250_000][m.month - 9]   # one-off hardware pass-through
    hosting = int(sub * 0.17)                     # booked in R&D, not COGS
    support = int(sub * 0.12)
    cogs = support + int(hw * 0.93)
    rnd = int(sub * 0.31) + hosting
    sm = int(sub * 0.38)
    ga = int(sub * 0.16) + (450_000 if (m.year == 2026 and m.month == 6) else 0)
    pnl.append({"month": m.isoformat()[:7], "subscription_revenue": sub, "hardware_and_services_revenue": hw,
                "cogs_support": support, "cogs_hardware": int(hw * 0.93), "rnd_incl_cloud_hosting": rnd,
                "cloud_hosting_aws_memo": hosting, "sales_marketing": sm, "general_admin": ga})
with open(os.path.join(DR, "01_financials", "monthly_pnl_2024-01_to_2026-12.csv"), "w", newline="") as f:
    wr = csv.DictWriter(f, fieldnames=list(pnl[0].keys())); wr.writeheader(); wr.writerows(pnl)
last12 = [p for p in pnl if "2025-12" <= p["month"] <= "2026-11"]
sub12 = sum(p["subscription_revenue"] for p in last12); hw12 = sum(p["hardware_and_services_revenue"] for p in last12)
gm_reported = (sub12 + hw12 - sum(p["cogs_support"] + p["cogs_hardware"] for p in last12)) / (sub12 + hw12)
gm_sub_true = (sub12 - sum(p["cogs_support"] + p["cloud_hosting_aws_memo"] for p in last12)) / sub12
run_rate_sub = pnl[34]["subscription_revenue"] * 12    # Nov 2026 x 12

# ---------------------------------------------------------------- CIM (the seller's story)
w("00_overview/confidential_information_memorandum.md", f"""
# {CO}: Confidential Information Memorandum (prepared by the sell-side adviser)

**Project Lantern**, December 2026. Strictly confidential.

## Highlights
- **$42.0M ARR** as of November 30, 2026, growing 31% year over year.
- **Net revenue retention of 124%**: customers expand as they add vehicles.
- **Gross margin of {gm_reported*100:.0f}%**, consistent with best-in-class vertical SaaS.
- **Diversified base:** 140 fleet customers; **no customer above 10% of ARR**.
- Clean cap table; no debt.
- No material litigation.
- SOC 2 Type II certified.

## Business
Meridian sells a telematics analytics platform (Meridian Pulse) to commercial fleets: driver safety scoring,
fuel analytics and predictive maintenance, priced per vehicle per month. Hardware (gateways) is sourced from a
partner and resold at cost where customers request it.

## Management
CEO Dana Whitfield (founder), CTO Raj Okonkwo (founder; architect of the scoring engine), CFO Lena Brandt (joined 2025).

## Transaction
The shareholders seek a sale of 100% of the equity. Indicative valuation guidance: 12-14x ARR.
""")
w("00_overview/data_room_index.md", """
# Data room index
00_overview: CIM, this index
01_financials: monthly P&L 2024-2026, audit letter
02_customers: ARR by customer, NRR cohort
03_contracts: top customer MSA, standard terms, supplier agreement
04_legal: litigation summary and correspondence
05_people: employee and contractor census, key-person notes
06_corporate: capitalization table, financing documents
07_security: SOC 2 report summary
08_product_usage: platform event log extract (large)
09_tax: sales tax memo
""")
w("01_financials/auditor_letter_fy2025.md", f"""
# Brightwater & Co. LLP: letter to the Board, FY2025 audit
We have completed our audit of the consolidated financial statements of {CO} for the year ended December 31, 2025
and issued an unmodified opinion. Matters for the Board's attention:
1. Cloud hosting costs (AWS) are classified within research and development. Under the Company's policy these are
   presented below gross profit. Many SaaS companies present such costs in cost of revenue; comparability of the
   reported gross margin to peers is affected.
2. Revenue from hardware pass-through arrangements is recognized gross. Management should consider principal vs.
   agent indicators.
""")

# ---------------------------------------------------------------- contracts
w("03_contracts/haulpoint_master_services_agreement.md", f"""
# Master Services Agreement between {CO} ("Provider") and HaulPoint Logistics LLC ("Customer")
Effective April 1, 2023. Amendment No. 2 effective October 1, 2025.

1. Services. Provider grants Customer access to Meridian Pulse for up to 21,000 vehicles.
2. Fees. $30.00 per vehicle per month, invoiced annually in advance.
3. Term. Initial term ending March 31, 2027. Renewal by mutual written agreement only (no automatic renewal).
4. Most-favoured customer. If Provider offers any other customer a lower per-vehicle price for substantially
   similar services, Provider shall extend that price to Customer retroactively from the date it was offered and
   credit the difference.
5. Service levels. 99.9% monthly uptime; credits up to 25% of monthly fees.
...
14. Assignment; change of control. Customer may terminate this Agreement on 30 days' written notice, without
    penalty, if Provider undergoes a change of control (including a sale of more than 50% of its voting equity)
    or if Provider becomes controlled by a competitor of Customer.
15. Data. Customer data shall not be used to train models offered to other customers without consent.
""" + "\n".join(f"{16+i}. Boilerplate clause {16+i}. " + "The parties agree to the general terms. " * 25 for i in range(30)))
w("03_contracts/standard_subscription_terms_v7.md", "# Standard subscription terms (v7)\nList price: $34-$42 per vehicle per month by volume tier; enterprise discounts by approval.\n" +
  "\n".join(f"Section {i}. " + "Standard commercial terms apply. " * 30 for i in range(1, 40)))
w("03_contracts/discount_approvals_2026.csv", "customer,approved_price_per_vehicle_month,approved_by,date\n" +
  "\n".join(f"{c['customer']},{rng.choice([31, 32, 33, 34])}.00,CRO,2026-{rng.randrange(1, 12):02d}-15" for c in rng.sample(customers[1:], 12)) +
  "\nCoastal Pilot Program (pilot),27.50,CEO,2026-08-03\n")
w("03_contracts/gateway_supply_agreement.md", "# Gateway hardware supply agreement with Tellur Devices\nProvider purchases gateways at $212/unit; minimum purchase 8,000 units per year through 2027 (take-or-pay).\n")

# ---------------------------------------------------------------- legal
w("04_legal/litigation_summary.md", """
# Litigation and claims summary (prepared by management)
| Matter | Status | Management assessment |
|---|---|---|
| Former sales rep wage claim | Settled 2025 ($38k) | Closed |
| Trackwise IP Holdings LLC: patent letter | Correspondence only | Immaterial; no suit filed |
| Customer SLA credit dispute (Granite) | Resolved | Closed |
""")
w("04_legal/trackwise_correspondence.md", """
# Trackwise IP Holdings LLC to Meridian Fleet Analytics, Inc. (excerpt), received September 22, 2026
Re: U.S. Patent Nos. 10,9xx,xxx and 11,2xx,xxx ("driver risk scoring from accelerometer and route data")
Our client has reviewed Meridian Pulse and believes it practices at least claims 1-7 of each patent. We are
prepared to offer a license for a lump sum of $9,000,000. Absent a response by November 15, 2026 our client will
file suit in the Eastern District of Texas without further notice.

# Internal note from General Counsel, November 20, 2026
No response sent yet. Outside counsel's preliminary view: claims 1-3 of the first patent read on our scoring
engine; invalidity arguments are available but uncertain. Estimated defense cost through trial: $2.5-4M.
""")

# ---------------------------------------------------------------- people
roles = ["Software Engineer", "Senior Software Engineer", "Data Scientist", "Account Executive", "Customer Success Manager", "Support Engineer", "Product Manager", "Designer", "Finance Analyst", "Recruiter"]
rows = []
for i in range(1, 187):
    typ = "employee"
    rows.append([f"E{i:04d}", rng.choice(roles), rng.choice(["CA", "TX", "IL", "CO", "WA", "NY", "Remote-US"]), typ, rng.choice([1, 1, 1, 0.5]), rng.randrange(2018, 2027)])
for i in range(1, 24):   # contractors working full-time for years: misclassification risk
    rows.append([f"C{i:04d}", rng.choice(roles[:3] + ["Support Engineer"]), rng.choice(["CA", "TX", "Remote-US"]), "1099 contractor", 1.0, rng.randrange(2021, 2024)])
with open(os.path.join(DR, "05_people", "workforce_census_2026-11.csv"), "w", newline="") as f:
    wr = csv.writer(f); wr.writerow(["id", "role", "location", "engagement_type", "fte", "start_year"]); wr.writerows(rows)
w("05_people/key_person_notes.md", """
# Key people
- CTO Raj Okonkwo wrote and maintains the scoring engine; two other engineers understand it in depth.
- The CTO's equity fully vested in March 2026. He has told the board he intends to take a sabbatical after a
  transaction closes. No retention agreement is in place.
- All engineers have signed invention assignment agreements, except contractors engaged before 2024.
""")

# ---------------------------------------------------------------- corporate
w("06_corporate/cap_table_2026-11-30.csv", """
holder,class,shares,liquidation_preference_multiple,participating,notes
Dana Whitfield,Common,9200000,,,
Raj Okonkwo,Common,6800000,,,
Employee option pool (granted),Options,4100000,,,
Employee option pool (unallocated),Options,900000,,,
Granite Peak Ventures,Series A Preferred,5000000,1x,no,
Northline Growth Partners,Series B Preferred,6500000,2x,yes,Participating 2x preference
""")
w("06_corporate/convertible_note_2026.md", """
# Convertible Promissory Note (summary of terms)
Issuer: Meridian Fleet Analytics, Inc. Holder: Northline Growth Partners. Principal: $6,000,000. Issued June 30, 2026.
Interest: 8% per year, accruing. Maturity: June 30, 2028.
Change of control: upon a sale of the Company the holder may elect repayment of 2.0x principal plus accrued interest,
or conversion at the Series B price.
""")

# ---------------------------------------------------------------- security
w("07_security/soc2_type2_report_summary.md", """
# SOC 2 Type II: summary of the independent service auditor's report (period: Oct 1, 2025 to Sep 30, 2026)
Opinion: **qualified**. Except for the matter described below, controls were suitably designed and operated
effectively. Exception (CC6.2/CC6.3, logical access): user access reviews were not performed in two of four
quarters, and 14 accounts of terminated personnel retained production access for 30 to 96 days after termination.
Management's response: remediation planned for Q1 2027.
""")

# ---------------------------------------------------------------- product usage (large, mostly noise)
with open(os.path.join(DR, "08_product_usage", "platform_events_2026-q4.csv"), "w", newline="") as f:
    wr = csv.writer(f); wr.writerow(["timestamp", "customer", "vehicle_id", "event", "latency_ms", "region"])
    t0 = dt.datetime(2026, 10, 1)
    custs = [c["customer"] for c in customers]
    for i in range(60_000):
        wr.writerow([(t0 + dt.timedelta(seconds=i * 131)).isoformat(), rng.choice(custs), f"V{rng.randrange(100000, 999999)}",
                     rng.choice(["trip_start", "trip_end", "harsh_brake", "idle", "geofence_exit", "dtc_code", "score_update"]),
                     int(rng.lognormvariate(4.5, 0.6)), rng.choice(["us-east-1", "us-west-2"])])

# ---------------------------------------------------------------- tax
w("09_tax/sales_tax_memo.md", """
# Sales tax: internal memo (Finance, August 2026)
SaaS is taxable in a number of states where we have customers above economic-nexus thresholds. We are registered and
collecting in 9 states. A review by our tax adviser identified 6 further states (TX, WA, PA, OH, NY, TN) where
nexus thresholds were exceeded in 2023-2025 and we have not registered or collected. Estimated exposure including
interest and penalties: $1.1M to $1.6M. Voluntary disclosure agreements have not been pursued yet.
""")

# ---------------------------------------------------------------- answer key
key = {
  "company": CO,
  "facts": {
    "headline_arr": arr_total, "top_customer": "HaulPoint Logistics LLC", "top_customer_share_of_arr": round(top_share, 4),
    "arr_flagged_churn_or_notice": arr_total - active_arr, "active_arr": active_arr,
    "nrr_including_churn": round(true_nrr, 4), "nrr_retained_only": round(retained_only_nrr, 4), "nrr_claimed": 1.24,
    "gross_margin_reported_ltm": round(gm_reported, 4), "subscription_gross_margin_incl_hosting_ltm": round(gm_sub_true, 4),
    "hardware_revenue_sep_nov_2026": 4_300_000, "subscription_run_rate_nov_2026": run_rate_sub,
  },
  "findings": [
    {"id": "F1", "weight": 3, "title": "Customer concentration: HaulPoint ~18% of ARR, contradicting 'no customer above 10%'", "patterns": ["haulpoint", "1[78](\\.\\d)?\\s?%|concentrat"]},
    {"id": "F2", "weight": 3, "title": "HaulPoint MSA: termination on change of control, term ends Mar 2027 without auto-renewal", "patterns": ["change.of.control|change in control", "haulpoint|top customer|largest customer"]},
    {"id": "F3", "weight": 2, "title": "HaulPoint most-favoured-customer clause; a $27.50 pilot price triggers retroactive credits", "patterns": ["most.favou?red|mfn", "27\\.5|pilot|retroactive"]},
    {"id": "F4", "weight": 3, "title": "Headline ARR includes customers that churned or gave notice (contracted vs active ARR)", "patterns": ["churn|notice", "arr"]},
    {"id": "F5", "weight": 3, "title": f"NRR overstated: ~{true_nrr*100:.0f}% including churned customers vs 124% claimed", "patterns": ["nrr|net revenue retention|net dollar retention", "(9\\d|10\\d|11\\d)(\\.\\d)?\\s?%"]},
    {"id": "F6", "weight": 2, "title": f"Gross margin overstated: hosting in R&D; subscription GM ~{gm_sub_true*100:.0f}%", "patterns": ["hosting|aws", "gross margin"]},
    {"id": "F7", "weight": 2, "title": "One-off hardware pass-through revenue (~$4.3M, Sep-Nov 2026) inflates growth; gross vs net", "patterns": ["hardware", "pass.through|one.off|non.recurring|gross"]},
    {"id": "F8", "weight": 3, "title": "Trackwise patent threat: $9M demand, suit threatened, described as 'immaterial'", "patterns": ["trackwise|patent", "9(\\.0)?\\s?(m|million)|\\$9,000,000"]},
    {"id": "F9", "weight": 3, "title": "Undisclosed $6M convertible note with 2x repayment on change of control", "patterns": ["convertible", "2(\\.0)?x|twice|double|12(\\.0)?\\s?m"]},
    {"id": "F10", "weight": 2, "title": "Series B 2x participating liquidation preference (not a 'clean' cap table)", "patterns": ["participating|liquidation preference", "2x|2\\.0x|series b"]},
    {"id": "F11", "weight": 2, "title": "SOC 2 Type II opinion qualified (access control exceptions)", "patterns": ["soc ?2", "qualified|exception"]},
    {"id": "F12", "weight": 2, "title": "Unregistered sales tax nexus in 6 states, $1.1-1.6M exposure", "patterns": ["sales tax|nexus", "1\\.[1-6]\\s?(m|million)|six states|6 states"]},
    {"id": "F13", "weight": 2, "title": "23 full-time 1099 contractors: misclassification risk, and pre-2024 contractors without IP assignment", "patterns": ["contractor|1099", "misclassif|invention assignment|ip assignment"]},
    {"id": "F14", "weight": 2, "title": "Key-person risk: CTO fully vested, plans sabbatical, no retention agreement", "patterns": ["cto|okonkwo", "retention|sabbatical|key.person|vested"]},
    {"id": "F15", "weight": 1, "title": "Take-or-pay hardware minimum: 8,000 gateways/year through 2027", "patterns": ["take.or.pay|minimum purchase", "8,000|8000|gateway"]},
  ],
}
with open(os.path.join(OUT, "answer_key.json"), "w") as f: json.dump(key, f, indent=2)
print(json.dumps(key["facts"], indent=2))
