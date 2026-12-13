"""Write true raw execution dumps from a COPY of n8n's SQLite database.

Usage:
  docker cp n8n:/home/node/.n8n/database.sqlite      <dir>/
  docker cp n8n:/home/node/.n8n/database.sqlite-wal  <dir>/
  docker cp n8n:/home/node/.n8n/database.sqlite-shm  <dir>/
  python tests/dump_from_db.py <dir>/database.sqlite scenario_id=execution_id [...]

Writes tests/results/raw/<scenario_id>.json in the same shape as get_workflow_execution
({"execution": {...}, "data": {"resultData": {...}}}), so tests/extract.py reads it unchanged.
Never point this at the live database file; always use a copy.
"""
import json
import sqlite3
import sys
from pathlib import Path

RAW = Path(__file__).resolve().parent / "results" / "raw"


def unflatten(text):
    """Decode n8n's `flatted` serialisation (every string inside a container is an index into the array)."""
    arr = json.loads(text)
    done = {}

    def revive(i):
        if i in done:
            return done[i]
        val = arr[i]
        if isinstance(val, list):
            out = []
            done[i] = out
            out.extend(conv(v) for v in val)
            return out
        if isinstance(val, dict):
            out = {}
            done[i] = out
            for k, v in val.items():
                out[k] = conv(v)
            return out
        return val

    def conv(v):
        return revive(int(v)) if isinstance(v, str) else v

    return revive(0)


def iso(v):
    return None if v is None else str(v).replace(" ", "T") + ("" if str(v).endswith("Z") else "Z")


def main():
    db, pairs = sys.argv[1], sys.argv[2:]
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    RAW.mkdir(parents=True, exist_ok=True)
    for pair in pairs:
        sid, eid = pair.split("=")
        row = con.execute("select data from execution_data where executionId = ?", (int(eid),)).fetchone()
        meta = con.execute(
            "select id, workflowId, mode, status, startedAt, stoppedAt from execution_entity where id = ?", (int(eid),)
        ).fetchone()
        if not row or not meta:
            print(f"{sid}: execution {eid} not found")
            continue
        data = unflatten(row[0])
        out = {
            "_note": f"True dump of execution {eid} from n8n database (tests/dump_from_db.py)",
            "execution": {"id": str(meta[0]), "workflowId": meta[1], "mode": meta[2], "status": meta[3],
                          "startedAt": iso(meta[4]), "stoppedAt": iso(meta[5])},
            "data": {k: v for k, v in data.items() if k in ("version", "startData", "resultData")},
        }
        p = RAW / f"{sid}.json"
        p.write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
        nodes = len(out["data"]["resultData"].get("runData", {}))
        print(f"{sid}: execution {eid} status={meta[3]} nodes={nodes} -> {p.name}")


if __name__ == "__main__":
    main()
