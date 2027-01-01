"""Offline tests with minimal synthetic bundles. No signing credentials."""
import json
from pathlib import Path
import plistlib
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

APP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP / 'scripts'))
from check_iphone import hermes_compiler, verify


class BundleTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.config = json.loads((APP / 'app.json').read_text(encoding='utf8'))['expo']
        self.site = {
            'privacyApproved': True, 'siteUrl': 'https://site.invalid', 'backendUrl': 'https://backend.invalid',
            'supabaseUrl': 'https://auth.invalid', 'supabasePublishableKey': 'fictional-key',
        }
        self.identifier = 'org.example.mirra'
        self.info = {
            **self.config['ios']['infoPlist'], 'DTPlatformName': 'iphoneos', 'DTSDKName': 'iphoneos26.0',
            'DTXcode': '2600', 'MinimumOSVersion': '16.4', 'CFBundleIdentifier': self.identifier,
            'CFBundleExecutable': self.config['name'], 'CFBundleShortVersionString': self.config['version'],
            'CFBundleVersion': '2', 'UIDeviceFamily': [1], 'CFBundleURLTypes': [{'CFBundleURLSchemes': ['mirra']}],
        }
        self.privacy = dict(self.config['ios']['privacyManifests'])
        self.js = json.dumps(list(self.site.values())).encode()

    def build(self, simulator=False):
        files = {
            'Info.plist': plistlib.dumps(self.info, fmt=plistlib.FMT_BINARY),
            'PrivacyInfo.xcprivacy': plistlib.dumps(self.privacy),
            'main.jsbundle': self.js, 'Mirra': b'fixture', 'Assets.car': b'fixture',
        }
        if simulator:
            path = self.root / 'Mirra.app'
            path.mkdir(exist_ok=True)
            for name, data in files.items():
                (path / name).write_bytes(data)
        else:
            path = self.root / 'sample.ipa'
            with ZipFile(path, 'w') as archive:
                for name, data in files.items():
                    archive.writestr('Payload/Mirra.app/' + name, data)
                archive.writestr('Payload/Mirra.app/_CodeSignature/CodeResources', b'fixture')
        return path

    def check(self, path, simulator=False):
        return verify(path, simulator=simulator, config=self.config, site=self.site, bundle_id=self.identifier)

    def test_simulator_and_device_are_distinct(self):
        self.assertIn('iphoneos', self.check(self.build()))
        self.info.update(DTPlatformName='iphonesimulator', DTSDKName='iphonesimulator26.5')
        path = self.build(simulator=True)
        self.assertIn('iphonesimulator', self.check(path, True))
        with self.assertRaisesRegex(ValueError, 'platform'):
            self.check(path)

    def test_reject_wrong_app_or_dangerous_configuration(self):
        for key, value in [('CFBundleIdentifier', 'wrong.id'), ('DTSDKName', 'iphoneos18.0'), ('DTXcode', '1640'),
                           ('UIFileSharingEnabled', True), ('UIBackgroundModes', []), ('CFBundleURLTypes', []),
                           ('NSAppTransportSecurity', {'NSAllowsArbitraryLoads': True}), ('ITSAppUsesNonExemptEncryption', True),
                           ('NSMicrophoneUsageDescription', 'Microphone'), ('UIDeviceFamily', [1, 2])]:
            with self.subTest(field=key), self.assertRaises(ValueError):
                old = self.info.get(key)
                self.info[key] = value
                try:
                    self.check(self.build())
                finally:
                    if old is None:
                        self.info.pop(key)
                    else:
                        self.info[key] = old

    def test_reject_tracking_stale_settings_or_embedded_demo(self):
        self.privacy['NSPrivacyTracking'] = True
        with self.assertRaisesRegex(ValueError, 'tracking'):
            self.check(self.build())
        self.privacy['NSPrivacyTracking'] = False
        self.site['backendUrl'] = 'https://backend.inva'
        with self.assertRaisesRegex(ValueError, 'backendUrl'):
            self.check(self.build())
        self.site['backendUrl'] = 'https://backend.invalid'
        self.js += b'mirra-simulator-fixture-only'
        with self.assertRaisesRegex(ValueError, 'simulator data'):
            self.check(self.build())

    def test_actual_hermes_bytecode_requires_complete_configuration_literals(self):
        source = self.root / 'fixture.js'
        target = self.root / 'fixture.hbc'
        source.write_bytes(b'globalThis.fixture = ' + self.js + b';')
        subprocess.run([hermes_compiler(), '-emit-binary', '-O', '-out', target, source],
                       check=True, capture_output=True, timeout=30)
        self.js = target.read_bytes()
        self.assertIn('metadata checks passed', self.check(self.build()))
        self.site['backendUrl'] = 'https://backend.inva'
        with self.assertRaisesRegex(ValueError, 'backendUrl'):
            self.check(self.build())

    def test_archive_layout_and_wrong_listing(self):
        archive = self.root / 'Mirra.xcarchive'
        applications = archive / 'Products/Applications'
        applications.mkdir(parents=True)
        app = applications / 'Mirra.app'
        self.build(simulator=True).rename(app)
        (app / '_CodeSignature').mkdir()
        (app / '_CodeSignature/CodeResources').write_bytes(b'fixture')
        self.assertIn('metadata checks passed', self.check(archive))
        (app / 'PrivacyInfo.xcprivacy').unlink()
        with self.assertRaises(FileNotFoundError):
            self.check(archive)
        self.info['CFBundleIdentifier'] = self.identifier = 'com.mirra.app'
        with self.assertRaisesRegex(ValueError, 'another app'):
            self.check(self.build())

    def test_reject_the_unsigned_build_identifier_even_with_signature_resources(self):
        self.info['CFBundleIdentifier'] = self.identifier = 'org.example.mirra.validation'
        with self.assertRaisesRegex(ValueError, 'test identifier'):
            self.check(self.build())

    def test_ambiguous_archive_and_simulator_bypass(self):
        ipa = self.build()
        with self.assertRaisesRegex(ValueError, 'simulator'):
            self.check(ipa, simulator=True)
        with ZipFile(ipa, 'a') as archive:
            archive.writestr('Payload/Second.app/Info.plist', b'')
        with self.assertRaisesRegex(ValueError, 'single app'):
            self.check(ipa)
        self.privacy['NSPrivacyCollectedDataTypes'] = []
        with self.assertRaisesRegex(ValueError, 'disclosures'):
            self.check(self.build())


if __name__ == '__main__':
    unittest.main()
