import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'infra' / 'deploy'))
from recovery import deletion_suffix, inventory_map, journal_checkpoint


class RecoveryTest(unittest.TestCase):
    def test_inventory_rejects_an_object_in_a_different_workspace(self):
        with self.assertRaisesRegex(ValueError, 'scoped object key'):
            inventory_map([['workspace-a', 'sources/workspace-b/document.pdf', None, 5, 'source']])

    def test_deletion_coverage_rejects_lost_or_rewritten_history(self):
        before = [[1, 'document', 'workspace-a', 'document-a']]
        after = before + [[2, 'work', 'workspace-b', 'work-b']]
        checkpoint = journal_checkpoint('installation-a', before)
        data = lambda records: json.dumps({'schema': 1, 'installation': 'installation-a', 'records': records})
        self.assertEqual(deletion_suffix(checkpoint, data(after)), after[1:])
        for invalid in ([], [[1, 'document', 'workspace-b', 'document-a']], before + [[3, 'work', 'workspace-b', 'work-b']]):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                deletion_suffix(checkpoint, data(invalid))
