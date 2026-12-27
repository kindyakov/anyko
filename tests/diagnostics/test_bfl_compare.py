import copy
import unittest

from scripts.bfl_compare import compare, corpus_id


def sample():
    path = dict(model="fixture", vision="fixture", permissions=["read"], corpus=corpus_id(),
                revision="test", connection="fixture", ocr="fixture", package="pilot", attempts=[
                    dict(status="completed", elapsedMs=50, firstMs=10, calls=[
                        dict(costRub="1", reread=None), dict(costRub="0.5", reread="amount",
                                                           prevented=1, delayed=0)])],
                debts=[dict(number="QA-VT-51", amountRub="145006.47", source="QA-5417",
                            interest=None, principal=None),
                       dict(number="QA-VT-52", amountRub="11500.25", source="QA-5417",
                            interest=None, principal=None)], totalRub="156506.72")
    legacy = dict(path, package="bfl-bankruptcy-v15")
    pilot = dict(copy.deepcopy(path), package="bfl-bankruptcy-v16")
    return dict(legacy=legacy, pilot=pilot)


class Comparison(unittest.TestCase):
    def test_same_or_swapped_paths_cannot_qualify(self):
        pair = sample()
        for old, new in (("v16", "v16"), ("v15", "v15"), ("v16", "v15")):
            pair["legacy"]["package"] = "bfl-bankruptcy-" + old
            pair["pilot"]["package"] = "bfl-bankruptcy-" + new
            self.assertFalse(compare(pair)["switch"])

    def test_decisions(self):
        report = compare(sample())
        self.assertTrue(report["switch"])
        self.assertIsNone(report["cli"])
        self.assertEqual(report["pilot"]["rereads"]["amount"]["prevented"], 1)
        self.assertEqual(report["pilot"]["knownRub"], "1.5")

    def test_fails_closed(self):
        for change in (dict(vision="different"), dict(corpus="other"), dict(permissions=[]),
                       dict(totalRub="0"), dict(debts=[]), dict(attempts=[])):
            pair = sample()
            pair["pilot"].update(change)
            self.assertFalse(compare(pair)["switch"])
        for change in (dict(amountRub="151000.00"), dict(source="older"), dict(interest="0"),
                       dict(number="QA-VT-52"), dict(principal="145006.47")):
            pair = sample()
            pair["pilot"]["debts"][0].update(change)
            self.assertFalse(compare(pair)["switch"])

    def test_interruption_and_unknown_charge(self):
        pair = sample()
        pair["pilot"]["attempts"].insert(0, dict(status="aborted", elapsedMs=20, firstMs=None,
            calls=[dict(costRub=None, reread=None)]))
        report = compare(pair)
        self.assertFalse(report["switch"])
        self.assertEqual(report["pilot"]["firstMs"], 30)
        self.assertEqual(report["pilot"]["unknownCharges"], 1)
        self.assertEqual(report["pilot"]["calls"], 3)
        self.assertEqual(report["pilot"]["elapsedMs"], 70)

    def test_price_and_time(self):
        for field, value in (("cost", "1.01"), ("elapsedMs", 51), ("elapsedMs", 600001)):
            pair = sample()
            run = pair["pilot"]["attempts"][0]
            if field == "cost":
                run["calls"][0]["costRub"] = value
            else:
                run[field] = value
            self.assertFalse(compare(pair)["switch"])

    def test_comparable_cli_and_total_budget(self):
        pair = sample()
        pair["cli"] = copy.deepcopy(pair["pilot"])
        self.assertEqual(compare(pair)["cli"]["knownRub"], "1.5")
        pair["cli"]["permissions"] = ["read", "write"]
        self.assertIsNone(compare(pair)["cli"])
        for path in (pair["legacy"], pair["pilot"]):
            path["attempts"][0]["calls"][0]["costRub"] = "15"
        self.assertFalse(compare(pair)["checks"]["budget"])
        self.assertFalse(compare(pair)["switch"])
