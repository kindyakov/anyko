import contextlib
from io import BytesIO, StringIO
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import URLError


sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'infra/windows'))
import updates


def release(tag, prerelease=False, draft=False):
    return {
        'tag_name': tag,
        'prerelease': prerelease,
        'draft': draft,
        'html_url': 'https://example.invalid/untrusted',
        'assets': [
            {'name': name, 'state': 'uploaded', 'size': 100}
            for name in ('Anyko-Setup-x64.exe', 'anyko-application-x64.zip',
                         'anyko-infrastructure-x64.zip', 'anyko-recognition-x64.zip')
        ],
    }


class ReleaseSelectionTests(unittest.TestCase):
    def test_selects_highest_new_complete_release_for_stable_installation(self):
        incomplete = release('v1.13.0')
        incomplete['assets'][2]['state'] = 'new'
        zip_only = release('v1.12.0')
        zip_only['assets'] = [{'name': 'Anyko-windows-x64.zip', 'state': 'uploaded', 'size': 100}]
        releases = [release('v1.2.0'), release('v1.11.0'), release('v1.10.0'),
                    release('v2.0.0-preview', prerelease=True), release('v3.0.0', draft=True),
                    incomplete, zip_only, release('v4.0.0', prerelease=True)]
        self.assertEqual(updates.newer_release('v1.1.0', releases), 'v1.11.0')
        self.assertIsNone(updates.newer_release('v1.11.0', releases))

    def test_preview_orders_numeric_suffixes_and_can_move_to_stable(self):
        releases = [release('v2.0.0-preview.10', prerelease=True),
                    release('v2.0.0-preview.2', prerelease=True)]
        self.assertEqual(updates.newer_release('v2.0.0-preview.1', releases), 'v2.0.0-preview.10')
        releases.append(release('v2.0.0'))
        self.assertEqual(updates.newer_release('v2.0.0-preview.10', releases), 'v2.0.0')

    def test_installer_tags_with_zero_padding_compare_numerically(self):
        releases = [release('v1.2.0'), release('v1.2.1')]
        self.assertEqual(updates.newer_release('v1.02.0', releases), 'v1.2.1')

    def test_checks_github_with_no_credentials_and_bounds_response(self):
        with patch.object(updates.urllib.request, 'urlopen', return_value=BytesIO(b'[]')) as send:
            self.assertEqual(updates.fetch_releases(), [])
        request = send.call_args.args[0]
        self.assertEqual(request.full_url, 'https://api.github.com/repos/kindyakov/anyko/releases?per_page=100')
        self.assertNotIn('Authorization', request.headers)
        self.assertGreater(send.call_args.kwargs['timeout'], 0)
        oversized = b' ' * (updates.RESPONSE_LIMIT + 1)
        with patch.object(updates.urllib.request, 'urlopen', return_value=BytesIO(oversized)):
            with self.assertRaises(ValueError):
                updates.fetch_releases()


class StartupCheckTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.state = self.root / '.anyko-release.ini'
        self.stopping = threading.Event()

    def install(self, tag):
        self.state.write_text(f'[release]\nversion={tag}\n[packages]\n', encoding='utf-8-sig')

    def test_unversioned_zip_or_bad_state_does_not_make_a_request(self):
        with patch.object(updates, 'fetch_releases') as fetch:
            updates.check_for_update(self.root, self.stopping, True)
            self.install('invalid version')
            updates.check_for_update(self.root, self.stopping, True)
        fetch.assert_not_called()

    def test_unavailable_network_or_bad_response_does_not_notify_or_change_installation(self):
        self.install('v1.0.0')
        state = self.state.read_bytes()
        for error in (URLError('offline'), json.JSONDecodeError('invalid', '', 0)):
            with self.subTest(error=type(error).__name__):
                with patch.object(updates, 'fetch_releases', side_effect=error):
                    with patch.object(updates, 'notify_update') as notify:
                        with contextlib.redirect_stdout(StringIO()) as output:
                            updates.check_for_update(self.root, self.stopping, True)
                        notify.assert_not_called()
                self.assertIn('could not check', output.getvalue())
        self.assertEqual(self.state.read_bytes(), state)

    def test_launch_returns_while_request_is_pending_and_stopping_suppresses_alert(self):
        self.install('v1.0.0')
        requested = threading.Event()
        resume = threading.Event()

        def delayed_releases():
            requested.set()
            resume.wait(2)
            return [release('v1.1.0')]

        with patch.object(updates, 'fetch_releases', side_effect=delayed_releases):
            with patch.object(updates, 'notify_update') as notify:
                try:
                    updates.start_update_check(self.root, self.stopping, True)
                    self.assertTrue(requested.wait(1))
                    thread = next(job for job in threading.enumerate()
                                  if job.name == 'anyko-update-check')
                    self.assertTrue(thread.daemon)
                    self.stopping.set()
                finally:
                    resume.set()
                thread.join(2)
                self.assertFalse(thread.is_alive())
                notify.assert_not_called()

    def test_confirmation_opens_official_release_page(self):
        self.install('v1.0.0')
        with patch.object(updates, 'fetch_releases', return_value=[release('v1.1.0')]):
            with patch.object(updates.ctypes, 'WinDLL', create=True) as windows:
                with patch.object(updates.webbrowser, 'open') as browser:
                    with contextlib.redirect_stdout(StringIO()):
                        dialog = windows.return_value.MessageBoxW
                        dialog.return_value = 7  # IDNO
                        updates.check_for_update(self.root, self.stopping, True)
                        browser.assert_not_called()
                        dialog.return_value = 6  # IDYES
                        updates.check_for_update(self.root, self.stopping, True)
                    self.assertIn('v1.0.0', dialog.call_args.args[1])
                    self.assertIn('v1.1.0', dialog.call_args.args[1])
                    browser.assert_called_once_with('https://github.com/kindyakov/anyko/releases/tag/v1.1.0')
