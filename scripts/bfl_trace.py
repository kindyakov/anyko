"""Compare normalized observations of a single BFL value. Missing key = no observation.
Explicit null = the instrumented stage demonstrably omitted the value.
"""
import json
import sys

STAGES = (("parsed", "parser"), ("input", "context"), ("response", "model"),
          ("operation", "execution"), ("stored", "storage"), ("ui", "ui"), ("docx", "docx"))


def inspect_trace(trace):
    if trace.get("original") is None:
        return "unknown"
    for stage, cause in STAGES:
        if stage not in trace:
            return "unknown"
        if trace[stage] != trace["original"]:
            return cause
    return "match"


def summarize(rows):
    observed = [r for r in rows if "response" in r["trace"] and r["trace"].get("original") is not None]
    filled = [r for r in observed if r["trace"]["response"] is not None]
    correct = sum(r["trace"]["response"] == r["trace"]["original"] for r in filled)
    return dict(causes=[inspect_trace(r["trace"]) for r in rows],
                accuracy=correct / len(filled) if filled else None,
                completeness=len(filled) / len(observed) if observed else None,
                unobserved=len(rows) - len(observed),
                bindingErrors=sum(r["actualSource"] != r["expectedSource"] for r in filled),
                corrections=sum(r["corrected"] for r in rows))


if __name__ == "__main__":
    evidence = json.load(sys.stdin)
    print(json.dumps(dict(**summarize(evidence["values"]), timing=evidence["timing"],
                          billing=evidence["billing"]), indent=2))
