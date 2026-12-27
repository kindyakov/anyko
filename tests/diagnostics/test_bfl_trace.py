import unittest

from scripts.bfl_trace import inspect_trace, summarize


class TraceTest(unittest.TestCase):
    def setUp(self):
        self.trace = {stage: "11500.25" for stage in
                      ("original", "parsed", "input", "response", "operation", "stored", "ui", "docx")}

    def test_first_divergence(self):
        for stage, cause in (("parsed", "parser"), ("input", "context"), ("response", "model"),
                             ("operation", "execution"), ("stored", "storage"),
                             ("ui", "ui"), ("docx", "docx")):
            with self.subTest(stage=stage):
                trace = self.trace.copy()
                trace[stage] = None if stage in ("input", "stored") else "151000.00"
                self.assertEqual(inspect_trace(trace), cause)
        self.assertEqual(inspect_trace(dict(self.trace, parsed="1", response="2")), "parser")
        self.assertEqual(inspect_trace(self.trace), "match")

    def test_missing_evidence(self):
        del self.trace["input"]
        self.assertEqual(inspect_trace(dict(self.trace, response="1")), "unknown")
        self.assertEqual(inspect_trace(dict(self.trace, docx="1")), "unknown")

    def test_metrics_use_distinct_denominators(self):
        first = dict(trace=self.trace, expectedSource="QA-5417", actualSource="QA-5417", corrected=False)
        second = dict(first, trace=dict(self.trace, response="1"), actualSource="other", corrected=True)
        third = dict(first, trace=dict(self.trace, response=None), actualSource=None)
        result = summarize([first, second, third])
        self.assertEqual(result["accuracy"], 0.5)
        self.assertEqual(result["completeness"], 2 / 3)
        self.assertEqual(result["bindingErrors"], 1)
        self.assertEqual(result["corrections"], 1)
        self.assertEqual(result["causes"], ["match", "model", "model"])
