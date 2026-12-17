#!/usr/bin/env python3
"""Host-only tests for the disposable Android QA AVD configuration."""
import importlib.util
import os
from pathlib import Path
import stat
import struct
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


SPEC = importlib.util.spec_from_file_location('configure_android_qa_avd', Path(__file__).with_name('configure_android_qa_avd.py'))
avd = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(avd)


class ConfigureAndroidQaAvdTest(unittest.TestCase):
    environment = {
        'GITHUB_ACTIONS': 'true',
        'RUNNER_ENVIRONMENT': 'github-hosted',
        'GITHUB_REPOSITORY': 'hebi10/travelframe',
        'GITHUB_EVENT_NAME': 'workflow_dispatch',
        'GITHUB_WORKFLOW': 'Body Frame exact-main Android OS QA',
    }
    expected = {
        'mobile': (720, 1600, 320),
        'tablet': (1200, 1920, 240),
        'phone-360dp': (720, 1600, 320),
        'phone-412dp': (824, 1832, 320),
        'tablet-600dp': (900, 1600, 240),
        'tablet-750dp': (1200, 1920, 256),
    }

    def test_every_allowlisted_profile_has_its_exact_dimensions(self):
        self.assertEqual(avd.PROFILES, self.expected)
        for profile, (width, height, density) in self.expected.items():
            with self.subTest(profile=profile):
                result = avd.configure_ini(b'avd.name=test\n', profile).decode('utf-8').splitlines()
                settings = dict(line.split('=', 1) for line in result)
                self.assertEqual(settings['hw.lcd.width'], str(width))
                self.assertEqual(settings['hw.lcd.height'], str(height))
                self.assertEqual(settings['hw.lcd.density'], str(density))
                self.assertEqual(settings['skin.name'], f'{width}x{height}')
                self.assertEqual(settings['skin.path'], f'{width}x{height}')
                self.assertEqual(settings['avd.name'], 'test')

    def test_only_five_target_keys_change_and_duplicate_targets_are_removed(self):
        original = (b'# keep this comment\r\navd.name=test\r\nhw.lcd.width=1080\r\n'
                    b'hw.lcd.width = 1080\r\nhw.lcd.height=1920\r\nhw.lcd.density=420\r\n'
                    b'skin.name=pixel_2\r\nskin.path=/sdk/skins/pixel_2\r\n'
                    b'hw.lcd.widthExtra=untouched\r\nhw.camera.back=emulated\r\n')
        configured = avd.configure_ini(original, 'phone-412dp')
        self.assertEqual(configured, (b'# keep this comment\r\navd.name=test\r\nhw.lcd.width=824\r\n'
                                      b'hw.lcd.height=1832\r\nhw.lcd.density=320\r\n'
                                      b'skin.name=824x1832\r\nskin.path=824x1832\r\n'
                                      b'hw.lcd.widthExtra=untouched\r\nhw.camera.back=emulated\r\n'))
        self.assertEqual(avd.configure_ini(configured, 'phone-412dp'), configured)

    def test_missing_keys_are_added_without_changing_unrelated_values(self):
        original = b'custom=value=with=equals\nhw.camera.front=none'
        configured = avd.configure_ini(original, 'tablet-600dp')
        self.assertTrue(configured.startswith(original + b'\n'))
        for item in (b'hw.lcd.width=900\n', b'hw.lcd.height=1600\n', b'hw.lcd.density=240\n',
                     b'skin.name=900x1600\n', b'skin.path=900x1600\n'):
            self.assertIn(item, configured)
        self.assertEqual(avd.configure_ini(configured, 'tablet-600dp'), configured)

    def test_only_exact_api37_zero_target_is_corrected_before_boot(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            directory = root / 'test.avd'
            directory.mkdir()
            image = b'image.sysdir.1=system-images/android-37.0/google_apis/x86_64/\n'
            (directory / 'config.ini').write_bytes(image)
            descriptor = root / 'test.ini'
            descriptor.write_bytes(b'path=keep\r\ntarget=android-0\r\n')
            env = dict(self.environment, ANDROID_AVD_HOME=temporary, EXPECTED_ANDROID_SDK='37')
            for original in ('target=android-0', 'target=android-37.0'):
                result = avd.configure_avd('phone-412dp', 'test', env)
                self.assertEqual(result['originalTarget'], original)
                self.assertEqual(result['configuredTarget'], 'target=android-37.0')
                self.assertEqual(descriptor.read_bytes(), b'path=keep\r\ntarget=android-37.0\r\n')
            for content, config in ((b'target=android-36\n', image),
                                    (b'target=android-0\ntarget=android-37.0\n', image),
                                    (b'target=android-0\n', image.replace(b'37.0', b'36')),
                                    (b'target=android-0\n', image + image)):
                descriptor.write_bytes(content)
                with self.assertRaises(ValueError):
                    avd.configure_api37_target(descriptor, config)
                self.assertEqual(descriptor.read_bytes(), content)
            alias = root / 'alias.ini'
            alias.symlink_to(descriptor)
            with self.assertRaises(ValueError):
                avd.configure_api37_target(alias, image)

    def test_invalid_profile_or_config_is_rejected(self):
        for profile in ('', 'phone-360dp/../../other', 'custom', 'Mobile'):
            with self.subTest(profile=profile), self.assertRaises(ValueError):
                avd.configure_ini(b'avd.name=test\n', profile)
        for content in (None, b'\x00', b'\xff', b'x' * (1024 * 1024 + 1)):
            with self.subTest(content_type=type(content)), self.assertRaises((ValueError, UnicodeError)):
                avd.configure_ini(content, 'mobile')

    def test_non_hosted_or_unapproved_workflow_fails_before_path_access(self):
        changes = [
            {'GITHUB_ACTIONS': 'false'}, {'RUNNER_ENVIRONMENT': 'self-hosted'},
            {'GITHUB_REPOSITORY': 'other/repository'}, {'GITHUB_EVENT_NAME': 'push'},
            {'GITHUB_WORKFLOW': 'unrelated workflow'}, {'GITHUB_WORKFLOW': ''},
        ]
        for change in changes:
            with self.subTest(change=change), patch.object(avd, 'avd_config_path') as path:
                with self.assertRaisesRegex(RuntimeError, 'GitHub-hosted manual QA'):
                    avd.configure_avd('mobile', 'test', dict(self.environment, **change))
                path.assert_not_called()

    def test_avd_name_and_root_are_confined_to_the_existing_directory(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / 'avd'
            folder = root / 'test.avd'
            folder.mkdir(parents=True)
            (folder / 'config.ini').write_bytes(b'avd.name=test\n')
            self.assertEqual(avd.avd_config_path(str(root), 'test'), folder / 'config.ini')
            for name in ('', '.', '..', '../test', 'test/../test', 'test\\other', 'test.avd',
                         '/tmp/test', 'test\nother', 'a' * 65):
                with self.subTest(name=name), self.assertRaises(ValueError):
                    avd.avd_config_path(str(root), name)
            for invalid_root in ('', 'relative/path', str(root / 'absent')):
                with self.subTest(root=invalid_root), self.assertRaises(ValueError):
                    avd.avd_config_path(invalid_root, 'test')
            with self.assertRaises(ValueError):
                avd.avd_config_path(str(root), 'missing')

    def test_symlinked_avd_or_config_cannot_escape_selected_root(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / 'avd'
            outside = Path(temporary) / 'outside'
            root.mkdir(); outside.mkdir()
            (outside / 'config.ini').write_bytes(b'untouched=true\n')
            try:
                (root / 'linked.avd').symlink_to(outside, target_is_directory=True)
            except OSError as error:
                self.skipTest(f'Symlink creation unavailable: {error}')
            with self.assertRaises(ValueError):
                avd.avd_config_path(str(root), 'linked')
            folder = root / 'filelink.avd'
            folder.mkdir()
            (folder / 'config.ini').symlink_to(outside / 'config.ini')
            with self.assertRaises(ValueError):
                avd.avd_config_path(str(root), 'filelink')
            self.assertEqual((outside / 'config.ini').read_bytes(), b'untouched=true\n')

    def test_configure_writes_only_the_selected_avd_and_retains_mode(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / 'avd'
            first = root / 'test.avd'
            second = root / 'other.avd'
            first.mkdir(parents=True); second.mkdir()
            original = b'avd.name=test\nhw.ramSize=3072\nskin.name=pixel_2\n'
            (first / 'config.ini').write_bytes(original)
            (second / 'config.ini').write_bytes(b'avd.name=other\n')
            os.chmod(first / 'config.ini', 0o640)
            environ = dict(self.environment, ANDROID_AVD_HOME=str(root))
            proof = avd.configure_avd('tablet-750dp', 'test', environ)
            configured = (first / 'config.ini').read_bytes()
            self.assertEqual(configured, avd.configure_ini(original, 'tablet-750dp'))
            self.assertEqual((second / 'config.ini').read_bytes(), b'avd.name=other\n')
            self.assertEqual(stat.S_IMODE((first / 'config.ini').stat().st_mode), 0o640)
            self.assertEqual(proof['configuredPixels'], [1200, 1920])
            self.assertEqual(proof['configuredDensityDpi'], 256)
            self.assertIn('verified separately', proof['scope'])
            with self.assertRaises(ValueError):
                avd.configure_avd('unknown', 'test', environ)
            self.assertEqual((first / 'config.ini').read_bytes(), configured)


class VerifyAndroidQaDeviceTest(unittest.TestCase):
    environment = dict(ConfigureAndroidQaAvdTest.environment, ANDROID_SERIAL='emulator-5554', EXPECTED_ANDROID_SDK='26')

    @staticmethod
    def png(width, height):
        return b'\x89PNG\r\n\x1a\n' + struct.pack('>I4sII', 13, b'IHDR', width, height) + bytes(9)

    def outputs(self, width=720, height=1600, density=320):
        return {
            ('adb', 'devices', '-l'): b'List of devices attached\nemulator-5554 device product:test transport_id:1\n\n',
            ('adb', '-s', 'emulator-5554', 'shell', 'getprop', 'ro.kernel.qemu'): b'1\n',
            ('adb', '-s', 'emulator-5554', 'shell', 'getprop', 'ro.build.version.sdk'): b'26\n',
            ('adb', '-s', 'emulator-5554', 'shell', 'wm', 'size'): f'Physical size: {width}x{height}\n'.encode(),
            ('adb', '-s', 'emulator-5554', 'shell', 'wm', 'density'): f'Physical density: {density}\n'.encode(),
            ('adb', '-s', 'emulator-5554', 'exec-out', 'screencap', '-p'): self.png(width, height),
        }

    def make_runner(self, outputs):
        def run(command, **kwargs):
            self.assertEqual(kwargs['stdout'], subprocess.PIPE)
            self.assertEqual(kwargs['stderr'], subprocess.PIPE)
            self.assertTrue(kwargs['check'])
            self.assertEqual(kwargs['timeout'], 30)
            return SimpleNamespace(stdout=outputs[tuple(command)])
        return Mock(side_effect=run)

    def test_each_profile_is_verified_from_actual_physical_values_and_raw_png(self):
        for profile, (width, height, density) in ConfigureAndroidQaAvdTest.expected.items():
            with self.subTest(profile=profile):
                outputs = self.outputs(width, height, density)
                runner = self.make_runner(outputs)
                proof = avd.verify_device(profile, self.environment, runner)
                self.assertEqual(proof['status'], 'PASS')
                self.assertEqual(proof['physicalPixels'], [width, height])
                self.assertEqual(proof['effectivePixels'], [width, height])
                self.assertEqual(proof['physicalDensityDpi'], density)
                self.assertEqual(proof['effectiveDensityDpi'], density)
                self.assertEqual((proof['originalScreencap']['width'], proof['originalScreencap']['height']), (width, height))
                self.assertEqual(proof['deviceCount'], 1)
                self.assertTrue(proof['qemu'])
                self.assertEqual(proof['androidSdk'], 26)
                self.assertIn('XML require separate verification', proof['scope'])
                self.assertEqual(runner.call_count, 6)

    def test_matching_override_is_allowed_but_wrong_or_ambiguous_geometry_fails(self):
        for field, value, succeeds in [
            ('size', b'Physical size: 720x1600\nOverride size: 720x1600\n', True),
            ('size', b'Physical size: 1080x1920\nOverride size: 720x1600\n', False),
            ('size', b'Physical size: 720x1600\nOverride size: 1080x1920\n', False),
            ('size', b'Override size: 720x1600\n', False),
            ('size', b'Physical size: 720x1600\nPhysical size: 720x1600\n', False),
            ('size', b'Physical size: 720x1600\nUnknown output\n', False),
            ('density', b'Physical density: 320\nOverride density: 320\n', True),
            ('density', b'Physical density: 420\nOverride density: 320\n', False),
            ('density', b'Physical density: 320\nOverride density: 420\n', False),
            ('density', b'Physical density: 320\nPhysical density: 320\n', False),
            ('density', b'Override density: 320\n', False),
        ]:
            with self.subTest(field=field, value=value):
                outputs = self.outputs()
                outputs[('adb', '-s', 'emulator-5554', 'shell', 'wm', field)] = value
                if succeeds:
                    self.assertEqual(avd.verify_device('mobile', self.environment, self.make_runner(outputs))['status'], 'PASS')
                else:
                    with self.assertRaises((ValueError, RuntimeError)):
                        avd.verify_device('mobile', self.environment, self.make_runner(outputs))

    def test_tablet_750dp_requires_exact_physical_pixels_density_and_original_png(self):
        width, height, density = ConfigureAndroidQaAvdTest.expected['tablet-750dp']
        self.assertEqual((width, height, density), (1200, 1920, 256))
        self.assertEqual((width * 160, height * 160), (750 * density, 1200 * density))
        self.assertEqual(width * 8, height * 5)
        for bad_size in ((1125, 1800), (1126, 1800), (1201, 1920)):
            with self.subTest(size=bad_size), self.assertRaises(RuntimeError):
                avd.verify_device('tablet-750dp', self.environment,
                                  self.make_runner(self.outputs(bad_size[0], bad_size[1], density)))
        with self.assertRaises(RuntimeError):
            avd.verify_device('tablet-750dp', self.environment,
                              self.make_runner(self.outputs(width, height, 240)))
        outputs = self.outputs(width, height, density)
        outputs[('adb', '-s', 'emulator-5554', 'exec-out', 'screencap', '-p')] = self.png(1201, height)
        with self.assertRaisesRegex(RuntimeError, 'Original screencap mismatch'):
            avd.verify_device('tablet-750dp', self.environment, self.make_runner(outputs))

    def test_original_png_ihdr_must_match_the_profile(self):
        for image in [b'', b'\x89PNG\r\n\x1a\n', self.png(1080, 1920),
                      b'\x89PNG\r\n\x1a\n' + struct.pack('>I4sII', 12, b'IHDR', 720, 1600) + bytes(9),
                      b'\x89PNG\r\n\x1a\n' + struct.pack('>I4sII', 13, b'FAKE', 720, 1600) + bytes(9)]:
            with self.subTest(image=image):
                outputs = self.outputs()
                outputs[('adb', '-s', 'emulator-5554', 'exec-out', 'screencap', '-p')] = image
                with self.assertRaises(RuntimeError):
                    avd.verify_device('mobile', self.environment, self.make_runner(outputs))

    def test_only_one_connected_matching_emulator_is_accepted(self):
        for listing in [b'List of devices attached\n',
                        b'List of devices attached\nemulator-5554 offline\n',
                        b'List of devices attached\nemulator-5554 unauthorized\n',
                        b'List of devices attached\nemulator-5556 device\n',
                        b'List of devices attached\nemulator-5554 device\nemulator-5556 device\n',
                        b'List of devices attached\nemulator-5554 device\nusb-device device\n',
                        b'unexpected\nemulator-5554 device\n']:
            outputs = self.outputs()
            outputs[('adb', 'devices', '-l')] = listing
            runner = self.make_runner(outputs)
            with self.subTest(listing=listing), self.assertRaisesRegex(RuntimeError, 'Exactly one'):
                avd.verify_device('mobile', self.environment, runner)
            self.assertEqual(runner.call_count, 1)

    def test_untrusted_host_target_or_device_stops_before_screencap(self):
        for change in [{'GITHUB_ACTIONS': 'false'}, {'RUNNER_ENVIRONMENT': 'self-hosted'},
                       {'GITHUB_REPOSITORY': 'other/repo'}, {'GITHUB_EVENT_NAME': 'pull_request'},
                       {'GITHUB_WORKFLOW': 'unrelated'}, {'ANDROID_SERIAL': ''},
                       {'ANDROID_SERIAL': 'usb-device'}, {'ANDROID_SERIAL': 'emulator-5555'}]:
            runner = self.make_runner(self.outputs())
            with self.subTest(change=change), self.assertRaises((ValueError, RuntimeError)):
                avd.verify_device('mobile', dict(self.environment, **change), runner)
            runner.assert_not_called()
        for key, value in [(('adb', '-s', 'emulator-5554', 'shell', 'getprop', 'ro.kernel.qemu'), b'0\n'),
                           (('adb', '-s', 'emulator-5554', 'shell', 'getprop', 'ro.build.version.sdk'), b'35\n')]:
            outputs = self.outputs(); outputs[key] = value
            runner = self.make_runner(outputs)
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                avd.verify_device('mobile', self.environment, runner)
            self.assertFalse(any('screencap' in call.args[0] for call in runner.call_args_list))

    def test_adb_failure_is_propagated_and_never_a_pass(self):
        runner = Mock(side_effect=subprocess.CalledProcessError(1, ['adb', 'devices', '-l']))
        with self.assertRaises(subprocess.CalledProcessError):
            avd.verify_device('mobile', self.environment, runner)
        runner.assert_called_once()


if __name__ == '__main__':
    unittest.main()
