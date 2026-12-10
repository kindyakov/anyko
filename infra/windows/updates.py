"""Check published Anyko Windows releases from the local launcher."""
import configparser
import ctypes
from ctypes import wintypes
import http.client
import json
import re
import threading
import urllib.request
import webbrowser


REPOSITORY = 'kindyakov/anyko'
RELEASES_API = f'https://api.github.com/repos/{REPOSITORY}/releases?per_page=100'
RELEASE_PAGE = f'https://github.com/{REPOSITORY}/releases/tag/'
WINDOWS_ASSETS = {
    'Anyko-Setup-x64.exe',
    'anyko-application-x64.zip',
    'anyko-infrastructure-x64.zip',
    'anyko-recognition-x64.zip',
}
VERSION = re.compile(
    r'v([0-9]+)\.([0-9]+)\.([0-9]+)'
    r'(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?'
)
RESPONSE_LIMIT = 4 * 1024 * 1024
REQUEST_TIMEOUT = 5


def version_key(tag):
    match = VERSION.fullmatch(tag) if isinstance(tag, str) and len(tag) <= 100 else None
    if not match:
        return None
    major, minor, patch, suffix = match.groups()
    identifiers = tuple((0, int(part)) if part.isdigit() else (1, part)
                        for part in suffix.split('.')) if suffix else ()
    return int(major), int(minor), int(patch), suffix is None, identifiers


def read_installed_version(root):
    state = configparser.ConfigParser(interpolation=None)
    state.read(root / '.anyko-release.ini', encoding='utf-8-sig')
    return state.get('release', 'version', fallback=None)


def newer_release(installed, releases):
    latest = version_key(installed)
    if latest is None:
        return None
    stable_installation = latest[3]
    target = None
    for release in releases:
        if not isinstance(release, dict) or release.get('draft') is not False:
            continue
        tag = release.get('tag_name')
        version = version_key(tag)
        if version is None or version <= latest:
            continue
        # A stable-looking tag marked as a prerelease cannot determine a channel after installation.
        if version[3] and release.get('prerelease') is not False:
            continue
        if stable_installation and not version[3]:
            continue
        assets = release.get('assets')
        if not isinstance(assets, list):
            continue
        uploaded = {
            asset['name'] for asset in assets
            if isinstance(asset, dict) and isinstance(asset.get('name'), str)
            and asset.get('state') == 'uploaded'
            and type(asset.get('size')) is int and asset['size'] > 0
        }
        if WINDOWS_ASSETS <= uploaded:
            latest, target = version, tag
    return target


def fetch_releases():
    request = urllib.request.Request(RELEASES_API, headers={
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'Anyko-Windows-Update',
        'X-GitHub-Api-Version': '2022-11-28',
    })
    with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT) as response:
        body = response.read(RESPONSE_LIMIT + 1)
    if len(body) > RESPONSE_LIMIT:
        raise ValueError('Release list exceeds the response limit')
    releases = json.loads(body)
    if not isinstance(releases, list):
        raise ValueError('Expected a list of releases')
    return releases


def notify_update(installed, target, stopping):
    message_box = ctypes.WinDLL('user32', use_last_error=True).MessageBoxW
    message_box.argtypes = [wintypes.HWND, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.UINT]
    message_box.restype = ctypes.c_int
    yes_no, information, default_no = 0x4, 0x40, 0x100
    foreground, topmost = 0x10000, 0x40000
    result = message_box(
        None,
        f'Доступна версия {target}. Установлена версия {installed}.\n\n'
        'Чтобы обновиться, завершите работу Anyko и запустите установщик.\n'
        'Открыть страницу выпуска?',
        'Обновление Anyko',
        yes_no | information | default_no | foreground | topmost,
    )
    if result == 6 and not stopping.is_set():  # IDYES
        webbrowser.open(RELEASE_PAGE + target)


def check_for_update(root, stopping, interactive):
    try:
        installed = read_installed_version(root)
        if version_key(installed) is None:
            return
        target = newer_release(installed, fetch_releases())
        if stopping.is_set():
            return
        if target is None:
            print(f'Anyko update: no newer Windows release (installed: {installed})', flush=True)
            return
        print(f'Anyko update: {target} is available (installed: {installed})', flush=True)
        if interactive:
            notify_update(installed, target, stopping)
    except (OSError, ValueError, configparser.Error, http.client.HTTPException, webbrowser.Error):
        if not stopping.is_set():
            print('Anyko update: could not check for a new release', flush=True)


def start_update_check(root, stopping, interactive):
    threading.Thread(target=check_for_update, args=(root, stopping, interactive),
                     name='anyko-update-check', daemon=True).start()
