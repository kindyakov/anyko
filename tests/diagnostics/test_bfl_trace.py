import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from bfl_trace_harness import run_replay

from scripts.bfl_trace import inspect_trace, summarize


class TraceTest(unittest.TestCase):
    def setUp(self):
        self.trace = {stage: "11500.25" for stage in
                      ("original", "parsed", "input", "response", "operation", "stored", "ui", "docx")}

    def test_first_divergence(self):
        expected = "11500.25"
        with TemporaryDirectory() as directory:
            control = run_replay(Path(directory))
        self.assertEqual(control, {stage: expected for stage in self.trace})
        self.assertEqual(inspect_trace(control), "match")

        for stage, cause, value in (
            ("parsed", "parser", None),
            ("input", "context", None),
            ("response", "model", "151000.00"),
            ("operation", "execution", None),
            ("stored", "storage", None),
            ("ui", "ui", None),
            ("docx", "docx", None),
        ):
            with self.subTest(stage=stage), TemporaryDirectory() as directory:
                trace = run_replay(Path(directory), cause)
                self.assertEqual(trace[stage], value)
                upstream = list(self.trace)[:list(self.trace).index(stage)]
                self.assertEqual({key: trace[key] for key in upstream},
                                 {key: expected for key in upstream})
                self.assertEqual(inspect_trace(trace), cause)

    def test_missing_evidence(self):
        with TemporaryDirectory() as directory:
            trace = run_replay(Path(directory), "model", omit_request_capture=True)
        self.assertNotIn("input", trace)
        self.assertEqual(trace["response"], "151000.00")
        self.assertEqual(inspect_trace(trace), "unknown")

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
