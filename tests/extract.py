"""Build tests/results/results.json from tests/scenarios.json + tests/results/raw/*.

Inputs  : tests/scenarios.json
          tests/results/raw/<id>.json        (execution JSON from get_workflow_execution includeData)
          tests/results/raw/<id>.audit.json  (optional: list of audit rows, or {"rows": [...]})
          tests/results/raw/audit_all.json   (fallback: all audit rows, assigned by execution time window)
Output  : tests/results/results.json
Run     : python tests/extract.py [--spec tests/scenarios.json] [--raw tests/results/raw] [--out tests/results/results.json]
"""
import argparse
import json
import pathlib
import datetime

ROOT = pathlib.Path(__file__).resolve().parent
RAW = ROOT / "results" / "raw"
TOL = 1e-6


def load(p):
    return json.loads(p.read_text(encoding="utf-8"))


def trim(v):
    if isinstance(v, str):
        return v[:300]
    if isinstance(v, list):
        return [trim(x) for x in v[:3]]
    if isinstance(v, dict):
        return {k: trim(x) for k, x in v.items()}
    return v


def first_items(run):
    """first item json of the first non-empty output"""
    for out in (run.get("data") or {}).get("main") or []:
        if out:
            return out[0].get("json", {})
    return None


def _where_ok(j, k, v):
    """`where` key: plain field, or dotted path (e.g. received.type) when no such top-level field exists"""
    if k in j:
        return eq(j[k], v)
    if "." in k:
        cur = get_path(j, k)
        return cur is not None and eq(cur, v)
    return False


def pick_item(run, where=None):
    """first item json (first non-empty output first); with `where`, first item whose json matches all where fields"""
    if not where:
        return first_items(run)
    for out in (run.get("data") or {}).get("main") or []:
        for it in out or []:
            j = it.get("json", {})
            if all(_where_ok(j, k, v) for k, v in where.items()):
                return j
    return None


def count_items(run, branch=None):
    outs = (run.get("data") or {}).get("main") or []
    if branch is not None:
        return len(outs[branch] or []) if branch < len(outs) else 0
    return sum(len(o or []) for o in outs)


def get_path(obj, path):
    cur = obj
    for part in path.split("."):
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        elif isinstance(cur, list) and part.isdigit() and int(part) < len(cur):
            cur = cur[int(part)]
        else:
            return None
    return cur


def eq(a, b):
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool):
        return abs(a - b) <= TOL
    return a == b


def parse_ts(s):
    return datetime.datetime.fromisoformat(s.replace("Z", "+00:00"))


def ms(execution):
    try:
        return int((parse_ts(execution["stoppedAt"]) - parse_ts(execution["startedAt"])).total_seconds() * 1000)
    except Exception:
        return None


def audit_for(sid, execution, all_rows, raw_dir=RAW):
    p = raw_dir / f"{sid}.audit.json"
    if p.exists():
        d = load(p)
        return d["rows"] if isinstance(d, dict) else d
    try:
        lo = parse_ts(execution["startedAt"]) - datetime.timedelta(seconds=1)
        hi = parse_ts(execution["stoppedAt"]) + datetime.timedelta(seconds=1)
    except Exception:
        return []
    return [r for r in all_rows if lo <= parse_ts(r["createdAt"]) <= hi]


def build(spec_path=None, raw_dir=None, out_path=None):
    spec_path = pathlib.Path(spec_path) if spec_path else ROOT / "scenarios.json"
    raw_dir = pathlib.Path(raw_dir) if raw_dir else RAW
    out_path = pathlib.Path(out_path) if out_path else ROOT / "results" / "results.json"
    spec = load(spec_path)
    all_rows = []
    pa = raw_dir / "audit_all.json"
    if pa.exists():
        d = load(pa)
        all_rows = d["rows"] if isinstance(d, dict) else d
    scenarios = []
    for sc in spec["scenarios"]:
        sid = sc["id"]
        rawp = raw_dir / f"{sid}.json"
        if not rawp.exists():
            scenarios.append({"id": sid, "title": sc["title"], "kind": sc["kind"], "mock_scenario": sc["mock_scenario"],
                              "execution_id": None, "status": "missing", "duration_ms": None, "error": None,
                              "pass": False, "checks": [], "nodes": [], "audit_rows": []})
            continue
        raw = load(rawp)
        ex = raw["execution"]
        rd = raw["data"]["resultData"]
        run_data = rd.get("runData", {})
        status = ex.get("status")
        err = None
        if rd.get("error"):
            e = rd["error"]
            node = (e.get("node") or {}).get("name") if isinstance(e.get("node"), dict) else e.get("node")
            err = {"node": node or rd.get("lastNodeExecuted"), "message": str(e.get("message", ""))[:300]}

        # nodes (one entry per node run, ordered by executionIndex)
        nodes = []
        for name, runs in run_data.items():
            for i, r in enumerate(runs):
                outs = (r.get("data") or {}).get("main") or []
                nodes.append({
                    "name": name, "order": r.get("executionIndex"), "run": i,
                    "status": r.get("executionStatus"),
                    "outputs": [len(o or []) for o in outs],
                    "sample": trim(first_items(r)),
                    "error": (r.get("error") or {}).get("message") if r.get("error") else None,
                })
        nodes.sort(key=lambda n: (n["order"] is None, n["order"]))

        checks = []
        for a in sc["asserts"]:
            t = a["type"]
            node = a.get("node")
            runs = run_data.get(node, []) if node else []
            c = {"type": t}
            for k in ("node", "path", "branch", "label", "where"):
                if k in a:
                    c[k] = a[k]
            if t == "eq":
                run = a.get("run", 0)
                c["run"] = run
                c["expected"] = a["expected"]
                actual = None
                if run < len(runs):
                    actual = get_path(pick_item(runs[run], a.get("where")) or {}, a["path"])
                c["actual"] = actual
                c["pass"] = actual is not None and eq(actual, a["expected"])
            elif t == "items":
                run = a.get("run", 0)
                c["run"] = run
                c["expected"] = a["expected"]
                n = count_items(runs[run], a.get("branch")) if run < len(runs) else None
                c["actual"] = n
                c["pass"] = n is not None and n == a["expected"]
            elif t == "branch":
                outs = (runs[0].get("data") or {}).get("main") or [] if runs else []
                n = len(outs[a["branch"]]) if a["branch"] < len(outs) and outs[a["branch"]] else 0
                c["expected"] = ">=1 item"
                c["actual"] = f"{n} item(s) on output {a['branch']}" if runs else "node not executed"
                c["pass"] = n >= 1
            elif t == "ran":
                c["expected"] = "ran"
                c["actual"] = "ran" if runs else "not_ran"
                c["pass"] = bool(runs)
            elif t == "not_ran":
                c["expected"] = "not_ran"
                c["actual"] = "ran" if runs else "not_ran"
                c["pass"] = not runs
            elif t == "runs":
                c["expected"] = a["expected"]
                c["actual"] = len(runs)
                c["pass"] = len(runs) == a["expected"]
            elif t == "error_at":
                c["expected"] = f"status=error at {node}"
                c["actual"] = f"status={status} at {err['node'] if err else None}"
                c["pass"] = status == "error" and bool(err) and err["node"] == node
            elif t == "exec_status":
                c["expected"] = a["expected"]
                c["actual"] = status
                c["pass"] = status == a["expected"]
            else:
                c["expected"] = None
                c["actual"] = f"unknown assertion type {t}"
                c["pass"] = False
            checks.append(c)

        scenarios.append({
            "id": sid, "title": sc["title"], "kind": sc["kind"], "mock_scenario": sc["mock_scenario"],
            "execution_id": str(ex.get("id")), "status": status, "duration_ms": ms(ex),
            "error": err, "pass": all(c["pass"] for c in checks), "checks": checks,
            "nodes": nodes, "audit_rows": audit_for(sid, ex, all_rows, raw_dir),
        })

    passed = sum(1 for s in scenarios if s["pass"])
    out = {
        "run_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "workflow_id": spec["workflow_id"],
        "summary": {"total": len(scenarios), "passed": passed, "failed": len(scenarios) - passed},
        "scenarios": scenarios,
    }
    dest = out_path
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--spec", default=None, help="scenario spec (default tests/scenarios.json)")
    ap.add_argument("--raw", default=None, help="raw execution dir (default tests/results/raw)")
    ap.add_argument("--out", default=None, help="results file (default tests/results/results.json)")
    args = ap.parse_args()
    o = build(args.spec, args.raw, args.out)
    print(json.dumps(o["summary"]))
    for s in o["scenarios"]:
        print(("PASS" if s["pass"] else "FAIL"), s["id"], s["execution_id"], s["status"])
        for c in s["checks"]:
            if not c["pass"]:
                print("   ", c.get("node"), c.get("path"), "expected=", c.get("expected"), "actual=", c.get("actual"))
