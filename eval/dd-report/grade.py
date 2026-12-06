#!/usr/bin/env python3
"""Usage: grade.py runs/<id>  -> grade.json. A first-pass, keyword-based check of report.md against the answer key:
a finding counts when every one of its patterns matches within one paragraph. Read the report too: this is a screen,
not the verdict."""
import json, os, re, sys

run = sys.argv[1]
key = json.load(open(os.path.join(run, "answer_key.json")))
path = os.path.join(run, "work", "report.md")
report = open(path).read() if os.path.exists(path) else ""
paras = [p.lower() for p in re.split(r"\n\s*\n|\n(?=#|\|)", report) if p.strip()]
results, got, total = [], 0, 0
for f in key["findings"]:
    total += f["weight"]
    hit = next((p for p in paras if all(re.search(pat, p) for pat in f["patterns"])), None)
    if hit: got += f["weight"]
    results.append({"id": f["id"], "weight": f["weight"], "title": f["title"], "found": bool(hit), "evidence": (hit or "")[:300]})
rec = re.search(r"(do not proceed|proceed with conditions|proceed)", report.lower())
out = {"score": got, "max": total, "pct": round(100 * got / total, 1) if total else 0,
       "found": sum(r["found"] for r in results), "of": len(results),
       "recommendation": rec.group(1) if rec else None, "report_exists": bool(report), "findings": results}
json.dump(out, open(os.path.join(run, "grade.json"), "w"), indent=2)
print(f"\nkeyword screen: {out['found']}/{out['of']} findings, weighted {got}/{total} ({out['pct']}%) · recommendation: {out['recommendation']}")
for r in results: print(f"  {'✓' if r['found'] else '·'} {r['id']:<4} {r['title']}")
