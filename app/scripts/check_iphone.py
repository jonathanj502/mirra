"""Inspect built iOS metadata without extracting an IPA or invoking any signing service."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
from xml.parsers.expat import ExpatError
from zipfile import BadZipFile, ZipFile

APP = Path(__file__).resolve().parent.parent


def hermes_compiler():
    platform = {'darwin': 'osx-bin', 'win32': 'win64-bin', 'linux': 'linux64-bin'}.get(sys.platform)
    if not platform:
        raise ValueError('Run the bytecode check on macOS, Windows or Linux.')
    compiler = APP / 'node_modules/hermes-compiler/hermesc' / platform / ('hermesc.exe' if os.name == 'nt' else 'hermesc')
    if not compiler.is_file():
        raise ValueError('Run npm ci in app to install the matching Hermes compiler.')
    return compiler


def check_settings(js, site):
    """Require whole string literals. Hermes stores adjacent strings without delimiters."""
    pending = {}
    for key in ['siteUrl', 'backendUrl', 'supabaseUrl', 'supabasePublishableKey']:
        value = site.get(key)
        if not isinstance(value, str) or not value.rstrip('/'):
            raise ValueError('Missing public setting for ' + key)
        pending[key] = value.rstrip('/').encode()

    if js.startswith(bytes.fromhex('c61fbc03c103191f')):
        compiler = hermes_compiler()
        with TemporaryDirectory() as temp:
            bundle = Path(temp, 'app.hbc')
            bundle.write_bytes(js)
            # Inspect the string table only. Never execute the app or print
            # disassembly, request URLs, keys or embedded customer details.
            with subprocess.Popen([str(compiler), '-dump-bytecode', str(bundle)], stdin=subprocess.DEVNULL,
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
                try:
                    for line in proc.stdout:
                        if line.startswith(b'Function<'):
                            break
                        match = re.fullmatch(rb's\d+\[ASCII, \d+\.\.\d+\]: (.*)', line.rstrip(b'\r\n'))
                        if match:
                            literal = match[1].rstrip(b'/')
                            pending = {k: v for k, v in pending.items() if literal != v}
                            if not pending:
                                break
                finally:
                    if proc.poll() is None:
                        proc.terminate()
    else:
        for name, value in list(pending.items()):
            if any(quote + value + suffix + quote in js for quote in [b'"', b"'"] for suffix in [b'', b'/']):
                del pending[name]
    if pending:
        raise ValueError('Missing or stale public setting for ' + next(iter(pending)))


@contextmanager
def contents(source):
    if source.suffix == '.ipa':
        with ZipFile(source) as archive:
            entries = archive.namelist()
            roots = [name[:-len('Info.plist')] for name in entries
                     if re.fullmatch(r'Payload/[^/]+\.app/Info\.plist', name)]
            if len(roots) != 1 or len(set(entries)) != len(entries):
                raise ValueError('Expected a single app with unambiguous archive entries.')
            prefix = roots[0]

            def read(name):
                item = archive.getinfo(prefix + name)
                if item.file_size > 64 * 1024 * 1024:
                    raise ValueError('Unexpectedly large metadata or JavaScript bundle.')
                return archive.read(item)

            yield read, lambda name: prefix + name in entries
    else:
        if source.suffix == '.xcarchive':
            apps = list((source / 'Products/Applications').glob('*.app'))
            if len(apps) != 1:
                raise ValueError('Expected one app in the Xcode archive.')
            source = apps[0]
        if source.suffix != '.app' or not source.is_dir():
            raise ValueError('Expected a built .app, .xcarchive or .ipa.')
        yield lambda name: (source / name).read_bytes(), lambda name: (source / name).is_file()


def verify(source, *, simulator, bundle_id, config, site):
    def require(condition, message):
        if not condition:
            raise ValueError(message)

    with contents(source) as (read, exists):
        info = plistlib.loads(read('Info.plist'))
        privacy = plistlib.loads(read('PrivacyInfo.xcprivacy'))
        js = read('main.jsbundle')
        platform = 'iphonesimulator' if simulator else 'iphoneos'
        require(not simulator or source.suffix == '.app', 'Only a simulator .app can use --simulator.')
        require(info.get('DTPlatformName') == platform, 'Wrong build platform.')
        sdk = re.fullmatch(platform + r'(\d+)(?:\.\d+)*', info.get('DTSDKName', ''))
        require(sdk and int(sdk[1]) >= 26, 'Build with the iOS 26 SDK or later.')
        require(int(info.get('DTXcode', '0')) >= 2600, 'Build with Xcode 26 or later.')
        require(int(info.get('MinimumOSVersion', '0').split('.')[0]) >= 13, 'Check the deployment target.')
        require(bundle_id and info.get('CFBundleIdentifier') == bundle_id, 'App identifier mismatch.')
        require(info.get('CFBundleShortVersionString') == config['version'] and info.get('CFBundleVersion'),
                'App version mismatch or missing build number.')
        require(info.get('UIDeviceFamily') == [1], 'This listing is configured for iPhone only.')
        require(info.get('CFBundleExecutable') == config['name'] and exists(config['name']) and exists('Assets.car'),
                'Missing app executable or compiled assets.')
        require(config['scheme'] in [s for item in info.get('CFBundleURLTypes', [])
                                     for s in item.get('CFBundleURLSchemes', [])], 'Missing email callback scheme.')
        require(set(info.get('UIBackgroundModes', [])) == {'audio'}, 'Unexpected background modes.')
        require(info.get('NSMicrophoneUsageDescription') == config['ios']['infoPlist']['NSMicrophoneUsageDescription'],
                'The installed microphone explanation differs from the reviewed text.')
        require(info.get('ITSAppUsesNonExemptEncryption') is False, 'Review the export compliance declaration.')
        require(not info.get('UIFileSharingEnabled'), 'File sharing would expose pending recordings.')
        require(not info.get('NSAppTransportSecurity', {}).get('NSAllowsArbitraryLoads'),
                'Transport security is disabled.')
        require(privacy.get('NSPrivacyTracking') is False and not privacy.get('NSPrivacyTrackingDomains'),
                'Review tracking declarations before release.')
        items = privacy.get('NSPrivacyCollectedDataTypes', [])
        expected = config['ios']['privacyManifests']['NSPrivacyCollectedDataTypes']
        require(len(items) == len(expected) and all(row in items for row in expected),
                'Packaged privacy disclosures differ from the reviewed app configuration.')
        require(js and b'mirra-simulator-fixture-only' not in js, 'Missing app bundle or simulator data present.')
        if not simulator:
            require(bundle_id.lower() != 'com.mirra.app', 'This bundle ID belongs to another app.')
            require(not bundle_id.lower().startswith('org.example.mirra.'), 'A test identifier cannot ship.')
            require(exists('_CodeSignature/CodeResources'), 'Missing code signature resources.')
            require(site.get('privacyApproved') is True, 'Privacy review is incomplete.')
            check_settings(js, site)
        return f"{platform} · {info['DTSDKName']} · {config['version']} ({info['CFBundleVersion']}) · metadata checks passed"


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('--simulator', action='store_true', help='Inspect the ordinary simulator .app only')
    args = parser.parse_args()
    try:
        config = json.loads((APP / 'app.json').read_text(encoding='utf8'))['expo']
        site = json.loads((APP.parent / 'website/release.json').read_text(encoding='utf8'))
        selected = os.environ.get('MIRRA_IOS_BUNDLE_IDENTIFIER', config['ios']['bundleIdentifier'])
        print(verify(args.source, simulator=args.simulator, bundle_id=selected, config=config, site=site))
        print('Signing identity, provisioning, device behavior and Apple validation must be checked separately.')
    except (OSError, KeyError, AttributeError, TypeError, BadZipFile, ExpatError, plistlib.InvalidFileException):
        parser.exit(1, 'Archive check failed. A required file or metadata field is missing or unreadable.\n')
    except ValueError as error:
        parser.exit(1, f'Archive check failed. {error}\n')
