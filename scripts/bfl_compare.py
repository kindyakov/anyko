"""Offline decision on the approved four-file BFL comparison. No provider access."""
import hashlib
import json
import sys
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "tests/fixtures/bfl-acceptance"
EXPECTED = json.loads((ROOT / "pilot/expected.json").read_text(encoding="utf-8"))
GROUPS = ("documentNumber", "registrationAddress", "contractNumber", "amount", "amountDate")


def corpus_id():
    digest = hashlib.sha256()
    for name in (EXPECTED["source"], EXPECTED["earlierSource"], "active/01-passport.png",
                 "pilot/mixed-text-photo.pdf", "pilot/expected.json"):
        digest.update(hashlib.sha256((ROOT / name).read_bytes()).digest())
    return digest.hexdigest()


def quality(path):
    debts = path.get("debts", [])
    expected = EXPECTED["activeContracts"]
    return dict(
        contracts=sorted((d["number"], d["amountRub"]) for d in debts)
                  == sorted((d["number"], d["amountRub"]) for d in expected),
        total=path.get("totalRub") == EXPECTED["bankTotalRub"],
        sources=bool(debts) and all(d.get("source") == EXPECTED["certificate"] for d in debts),
        breakdown=bool(debts) and all(d.get(key, "missing") is None for d in debts
                                       for key in ("principal", "interest")),
    )


def charges(calls):
    prices = [Decimal(str(c["costRub"])) for c in calls if c.get("costRub") is not None]
    if any(not p.is_finite() or p < 0 for p in prices):
        raise ValueError("Invalid charge")
    return dict(calls=len(calls), unknownCharges=len(calls) - len(prices),
                knownRub=str(sum(prices, Decimal(0))))


def summarize(path):
    attempts = path["attempts"]
    calls = []
    first = None
    elapsed = 0
    for attempt in attempts:
        duration = attempt["elapsedMs"]
        delay = attempt["firstMs"]
        if type(duration) is not int or duration < 0 or (
                delay is not None and (type(delay) is not int or not 0 <= delay <= duration)):
            raise ValueError("Invalid timing")
        if first is None and delay is not None:
            first = elapsed + delay
        elapsed += duration
        calls.extend(attempt["calls"])
    rereads = {}
    if any(call["reread"] not in (*GROUPS, None) for call in calls):
        raise ValueError("Unknown group")
    for group in GROUPS:
        reads = [call for call in calls if call["reread"] == group]
        impact = {key: sum(c[key] for c in reads) if reads and all(
            type(c.get(key)) is int and c[key] >= 0 for c in reads) else None
                  for key in ("prevented", "delayed")}
        rereads[group] = dict(**charges(reads), **impact)
    return dict(package=path["package"], revision=path["revision"], **charges(calls), firstMs=first, elapsedMs=elapsed, rereads=rereads,
                statuses=[a["status"] for a in attempts], quality=quality(path))


def compare(data):
    old, new = data["legacy"], data["pilot"]
    baseline, pilot = summarize(old), summarize(new)
    both = (baseline, pilot)
    comparable = (old.get("corpus") == new.get("corpus") == corpus_id()
                  and all(old.get(k) and old[k] == new.get(k)
                          for k in ("revision", "model", "vision", "permissions", "connection", "ocr"))
                  and old.get("package") == "bfl-bankruptcy-v15"
                  and new.get("package") == "bfl-bankruptcy-v16")
    known = all(p["calls"] and not p["unknownCharges"] for p in both)
    prices = [Decimal(p["knownRub"]) for p in both]
    checks = dict(**pilot["quality"], comparable=bool(comparable),
                  completed=all(p["statuses"] == ["completed"] and p["firstMs"] is not None
                                for p in both),
                  deadline=all(p["elapsedMs"] <= 600000 for p in both),
                  time=pilot["elapsedMs"] <= baseline["elapsedMs"],
                  price=prices[1] <= prices[0] if known else None,
                  budget=sum(prices) <= 30 if known else None)
    cli = data.get("cli")
    cli_report = None
    if cli and all(cli.get(k) and cli[k] == new.get(k) for k in (
            "corpus", "revision", "model", "vision", "permissions", "ocr", "connection")):
        cli_report = summarize(cli)
    return dict(legacy=baseline, pilot=pilot, checks=checks,
                switch=all(checks.values()), cli=cli_report)


if __name__ == "__main__":
    print(json.dumps(compare(json.load(sys.stdin)), indent=2))
