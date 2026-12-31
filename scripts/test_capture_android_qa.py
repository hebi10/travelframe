#!/usr/bin/env python3
"""Host-only checks for fixture integrity and UI selector interpretation."""
import importlib.util
import hashlib
import json
from pathlib import Path
import sqlite3
import struct
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, call, patch

spec = importlib.util.spec_from_file_location('capture_qa', Path(__file__).with_name('capture-android-qa.py'))
qa = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qa)


class CaptureHelpersTest(unittest.TestCase):
    def test_launcher_anr_preflight_ignores_healthy_emulator(self):
        device = Mock()
        device.shell.side_effect = lambda *args, **kwargs: '1' if args == ('getprop', 'ro.kernel.qemu') else ''
        device.dump.return_value = '<hierarchy><node text="BODY FRAME" /></hierarchy>'
        with tempfile.TemporaryDirectory() as tmp:
            evidence = qa.recover_launcher_anr(device, Path(tmp))
        self.assertEqual(evidence['status'], 'healthy')
        self.assertFalse(evidence['recovered'])
        device.run.assert_not_called()
        self.assertNotIn(call('am', 'force-stop', 'com.google.android.apps.nexuslauncher'), device.shell.call_args_list)

    def test_launcher_anr_preflight_preserves_evidence_and_recovers_only_once(self):
        device = Mock()
        dialog = '<hierarchy><node text="Pixel Launcher isn&#39;t responding"/><node text="Close app"/><node text="Wait"/></hierarchy>'
        device.shell.side_effect = lambda *args, **kwargs: '1' if args == ('getprop', 'ro.kernel.qemu') else ''
        device.dump.side_effect = [dialog, '<hierarchy><node text="Home"/></hierarchy>']
        png = b'\x89PNG\r\n\x1a\n' + bytes(35)
        device.run.return_value = png
        with tempfile.TemporaryDirectory() as tmp, patch.object(qa.time, 'sleep') as sleep:
            folder = Path(tmp)
            evidence = qa.recover_launcher_anr(device, folder)
            self.assertEqual((folder / 'launcher-anr.before.png').read_bytes(), png)
            self.assertIn('Pixel Launcher', (folder / 'launcher-anr.before.xml').read_text())
            self.assertTrue((folder / 'launcher-anr.after.xml').exists())
        self.assertEqual(evidence['status'], 'recovered')
        device.shell.assert_any_call('am', 'force-stop', 'com.google.android.apps.nexuslauncher')
        device.shell.assert_any_call('input', 'keyevent', 'KEYCODE_BACK')
        self.assertEqual(device.dump.call_count, 2)
        sleep.assert_called_once_with(2)

    def test_launcher_anr_preflight_never_modifies_physical_device(self):
        device = Mock()
        device.shell.return_value = '0'
        with self.assertRaisesRegex(RuntimeError, 'disposable Android emulator'):
            qa.recover_launcher_anr(device, Path('/tmp/unused'))
        device.dump.assert_not_called()
        device.run.assert_not_called()

    def test_launcher_anr_in_screen_readiness_fails_fast_with_system_reason(self):
        device = qa.Device()
        device.dump = Mock(return_value='<hierarchy><node text="Pixel Launcher isn&#39;t responding" /></hierarchy>')
        with self.assertRaisesRegex(RuntimeError, 'system Pixel Launcher ANR'):
            device.ready(['프로젝트 이름'], seconds=2)
        device.dump.assert_called_once()

    def test_launcher_anr_preflight_does_not_hide_other_app_or_persistent_anr(self):
        device = Mock()
        device.shell.side_effect = lambda *args, **kwargs: '1' if args == ('getprop', 'ro.kernel.qemu') else ''
        dialog = '<hierarchy><node text="Pixel Launcher isn&#39;t responding"/><node text="Close app"/><node text="Wait"/></hierarchy>'
        device.dump.side_effect = [dialog, dialog]
        device.run.return_value = b'\x89PNG\r\n\x1a\n' + bytes(35)
        with tempfile.TemporaryDirectory() as tmp, patch.object(qa.time, 'sleep'):
            with self.assertRaisesRegex(RuntimeError, 'persisted after one bounded'):
                qa.recover_launcher_anr(device, Path(tmp))
        self.assertEqual(device.dump.call_count, 2)

    def test_click_uses_clickable_parent_bounds_and_ignores_disabled_control(self):
        xml = '''<hierarchy><node clickable="true" enabled="false" bounds="[0,0][100,100]" content-desc="사진 수"/><node clickable="true" enabled="true" bounds="[10,40][310,100]"><node text="사진 수" enabled="true" bounds="[20,50][70,80]"/></node></hierarchy>'''
        self.assertEqual(qa.target_bounds(xml, '사진 수'), (160, 70))
        with self.assertRaises(RuntimeError):
            qa.target_bounds(xml, '삭제')

    def test_visual_profile_awaits_actual_screenshot_dimensions(self):
        import struct
        def png(width, height):
            return b'\x89PNG\r\n\x1a\n' + b'\x00'*8 + struct.pack('>II', width, height)
        device = Mock()
        self.assertIn(('tablet-750dp', '1200x1920', 256), qa.DESIGN_PROFILES)
        device.run.side_effect = [png(900, 1600), png(1200, 1920)]
        with patch.object(qa.time, 'sleep'):
            proof = qa.wait_for_visual_profile(device, '1200x1920', 256)
        self.assertEqual(proof['observedPixels'], [1200, 1920])
        self.assertEqual(proof['density'], 256)
        self.assertEqual(device.run.call_count, 2)
        device.run.side_effect = [png(1199, 1920)]
        with patch.object(qa.time, 'monotonic', side_effect=[0, 1]), patch.object(qa.time, 'sleep'):
            with self.assertRaisesRegex(RuntimeError, 'Display viewport did not settle'):
                qa.wait_for_visual_profile(device, '1200x1920', 256, timeout_seconds=.5)

    def test_versioned_rkstorage_fixture_has_no_cloud_owner_or_auth(self):
        import json
        values = qa.fixture_values('/data/user/0/' + qa.PACKAGE)
        projects = json.loads(values['body-frame.projects.v1'])
        photos = json.loads(values['travel-frame.photos.v1'])
        self.assertEqual(len(projects), 1)
        self.assertEqual([photo['sequence'] for photo in photos], [1, 2, 3])
        self.assertEqual(len({photo['uri'] for photo in photos}), 3)
        self.assertTrue(all(photo['projectId'] == projects[0]['id'] for photo in photos))
        self.assertTrue(all('/photo-' + photo['id'] + '.jpg' in photo['uri'] for photo in photos))
        self.assertFalse(any('firebase' in key or 'owner' in key for key in values))
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'RKStorage'
            qa.write_storage(path, values)
            with sqlite3.connect(path) as db:
                self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 1)
                self.assertEqual(dict(db.execute('SELECT key,value FROM catalystLocalStorage')), values)

    def test_empty_fixture_allows_new_project_sheet(self):
        import json
        values = qa.fixture_values('/data/user/0/' + qa.PACKAGE, False)
        self.assertEqual(json.loads(values['body-frame.projects.v1']), [])
        self.assertNotIn('body-frame.last-active-project-id.v1', values)

    def test_private_video_extraction_refuses_remote_other_package_and_traversal(self):
        app = '/data/user/0/' + qa.PACKAGE
        video_dir = app + '/files/made-videos'
        device = Mock()
        device.shell.side_effect = ['35', '10123', video_dir, video_dir + '/123-demo.mp4']
        evidence = {}
        self.assertEqual(qa.private_video_path('file://' + video_dir + '/123-demo.mp4', app, device, evidence), 'files/made-videos/123-demo.mp4')
        self.assertEqual(evidence['status'], 'verified-exact')
        for uri in ['https://example.com/a.mp4', 'file:///data/user/0/other/files/made-videos/a.mp4', 'file://' + app + '/files/made-videos/%2e%2e/a.mp4']:
            with self.assertRaises(ValueError):
                qa.private_video_path(uri, app, Mock(), {})

    def test_same_fd_capture_requires_exact_markers_metadata_paths_and_byte_count(self):
        app = '/data/data/com.haebi.photoguide'
        uri_path = '/data/user/0/com.haebi.photoguide/files/made-videos/123-demo.mp4'
        timestamp = '2026-12-16 00:00:00.123456789 +0000'
        meta = '12,345,8180,10123,1,4,' + timestamp + ',' + timestamp
        digest = hashlib.sha256(b'MP4!').hexdigest()
        line = meta + '|' + uri_path + '|' + uri_path + '|' + digest
        stderr = ('BF_VIDEO_BEGIN|' + line + '\nBF_VIDEO_END|' + line + '\n').encode()
        evidence = qa.validate_same_fd_video_capture(b'MP4!', stderr, 0, 10123, '123-demo.mp4')
        self.assertEqual(evidence['byteCount'], 4)
        self.assertEqual(evidence['remoteSha256'], digest)
        self.assertEqual(evidence['sha256'], digest)
        self.assertEqual((evidence['device'], evidence['inode']), ('12', '345'))
        for data, err, code in [
            (b'MP4!', stderr, 1),
            (b'MP4', stderr, 0),
            (b'MP4!x', stderr, 0),
            (b'MP4!', stderr.replace(b'BF_VIDEO_END', b'BF_VIDEO_BAD'), 0),
            (b'MP4!', stderr + b'extra\n', 0),
            (b'MP4!', stderr.replace(b'10123,1,4', b'10124,1,4'), 0),
            (b'MP4!', stderr.replace(b'10123,1,4', b'10123,2,4'), 0),
            (b'MP4!', stderr.replace(b'8180,10123', b'a180,10123'), 0),
            (b'MP4!', stderr.replace(uri_path.encode(), b'/data/user/0/other/files/made-videos/123-demo.mp4'), 0),
            (b'MP4!', stderr.replace(b'BF_VIDEO_END|12,345', b'BF_VIDEO_END|12,346'), 0),
            (b'MP4?', stderr, 0),
            (b'MP4!', stderr.replace(digest.encode(), b'0' * 64), 0),
            (b'MP4!', stderr.replace(digest.encode(), b'0' * 64, 1), 0),
            (b'MP4!', stderr.replace(digest.encode(), b'z' * 64), 0),
        ]:
            with self.subTest(data=data, stderr=err, code=code), self.assertRaises(RuntimeError):
                qa.validate_same_fd_video_capture(data, err, code, 10123, '123-demo.mp4')

    def test_same_fd_capture_rejects_invalid_size_and_name(self):
        timestamp = '2026-12-16 00:00:00.123456789 +0000'
        path = '/data/data/com.haebi.photoguide/files/made-videos/123-demo.mp4'
        for size in (0, qa.SAME_FD_VIDEO_MAX_BYTES + 1):
            meta = f'12,345,8180,10123,1,{size},{timestamp},{timestamp}'
            line = meta + '|' + path + '|' + path + '|' + '0' * 64
            stderr = ('BF_VIDEO_BEGIN|' + line + '\nBF_VIDEO_END|' + line + '\n').encode()
            with self.assertRaises(RuntimeError):
                qa.validate_same_fd_video_capture(b'', stderr, 0, 10123, '123-demo.mp4')
        with self.assertRaises(RuntimeError):
            qa.validate_same_fd_video_capture(b'', b'', 0, 10123, '../other.mp4')

    def test_same_fd_capture_accepts_only_hosted_fixture_and_complete_output(self):
        for sdk in (26, 27, 28):
            with self.subTest(sdk=sdk):
                self._check_same_fd_capture(sdk)

    def _check_same_fd_capture(self, sdk):
        app = '/data/data/com.haebi.photoguide'
        uri_path = '/data/user/0/com.haebi.photoguide/files/made-videos/123-demo.mp4'
        uri = 'file://' + uri_path
        photo_ids = ['qa-demo-photo-1', 'qa-demo-photo-2', 'qa-demo-photo-3']
        video = dict(id='123-demo', projectId=qa.PROJECT, photoIds=photo_ids)
        env = {'GITHUB_ACTIONS': 'true', 'RUNNER_ENVIRONMENT': 'github-hosted',
               'GITHUB_REPOSITORY': 'hebi10/travelframe', 'GITHUB_EVENT_NAME': 'workflow_dispatch',
               'GITHUB_WORKFLOW': 'Body Frame recapture verified existing APK', 'ANDROID_SERIAL': 'emulator-5554',
               'EXPECTED_ANDROID_SDK': str(sdk)}
        device = Mock()
        device.prefix = ['adb', '-s', 'emulator-5554']
        device.qa_synthetic_video_fixture = dict(appDirectory=app, projectId=qa.PROJECT, photoIds=photo_ids)
        device.run.return_value = 'device'
        def shell(*args, **kwargs):
            if args == ('getprop', 'ro.kernel.qemu'): return '1'
            if args == ('getprop', 'ro.build.version.sdk'): return str(sdk)
            if args == ('run-as', qa.PACKAGE, 'id', '-u'): return '10123'
            if args == ('run-as', qa.PACKAGE, 'pwd'): return app
            if args == ('am', 'force-stop', qa.PACKAGE): return ''
            raise AssertionError(f'unexpected command {args!r}')
        device.shell.side_effect = shell
        timestamp = '2026-12-16 00:00:00.123456789 +0000'
        meta = '12,345,8180,10123,1,4,' + timestamp + ',' + timestamp
        marker = (meta + '|' + uri_path + '|' + uri_path + '|' + hashlib.sha256(b'MP4!').hexdigest())
        stderr = ('BF_VIDEO_BEGIN|' + marker + '\nBF_VIDEO_END|' + marker + '\n').encode()
        probe = (b'BF\x00\n\r\xff', b'BF_QA_STDERR\n', 37)
        absent = (b'', b'', 1)
        wrong_uid = (b'', b'BF_VIDEO_ERROR:uid\n', 1)
        wrong_file = (b'', b'BF_VIDEO_ERROR:path4\n', 1)
        evidence = {}
        with patch.dict(qa.os.environ, env, clear=True), \
                patch.object(qa, 'capture_adb_output_limited', side_effect=[probe, absent, wrong_uid, wrong_file, (b'MP4!', stderr, 0), absent]) as capture:
            self.assertEqual(qa.read_private_video(device, uri, app, evidence, video), b'MP4!')
        self.assertEqual(evidence['status'], f'verified-api{sdk}-fd')
        self.assertEqual(evidence['androidSdk'], sdk)
        self.assertEqual(evidence['capture']['byteCount'], 4)
        self.assertEqual(evidence['capture']['remoteSha256'], hashlib.sha256(b'MP4!').hexdigest())
        self.assertTrue(evidence['shellTransportVerified'])
        self.assertTrue(evidence['appStopped'])
        device.shell.assert_any_call('am', 'force-stop', qa.PACKAGE, timeout=10)
        device.run.assert_called_once_with('get-state', timeout=10)
        self.assertEqual(evidence['negativeProbes'], {'wrongUid': True, 'wrongFile': True})
        self.assertEqual(capture.call_count, 6)
        self.assertEqual(capture.call_args_list[2].args[1:4], (0, 1024, 10))
        self.assertEqual(capture.call_args_list[3].args[1:4], (0, 1024, 10))
        uid_command = qa.shlex.split(capture.call_args_list[2].args[0][-1])
        file_command = qa.shlex.split(capture.call_args_list[3].args[0][-1])
        self.assertEqual((uid_command[8], uid_command[-1]), ('10124', 'wrong-uid'))
        self.assertEqual((file_command[7], file_command[-1]),
                         ('./files/photos/qa-demo-project/photo-qa-demo-photo-1.jpg', 'wrong-file'))
        args = capture.call_args_list[4].args
        self.assertEqual(args[0][:5], ['adb', '-s', 'emulator-5554', 'shell', '-T'])
        self.assertEqual((args[1], args[2], args[3]), (16 * 1024 * 1024, 8192, 30))
        command = qa.shlex.split(args[0][-1])
        self.assertEqual(command[:4], ['run-as', qa.PACKAGE, 'sh', '-c'])
        self.assertEqual(command[6:9], [uri_path, './files/made-videos/123-demo.mp4', '10123'])
        self.assertIn('exec 3<"$1"', command[4])
        self.assertIn('exec 4<"$2"', command[4])
        self.assertIn('sha256sum <&4', command[4])
        self.assertIn('dd bs=65536', command[4])

        for blocked in [(b'x', b'BF_VIDEO_ERROR:uid\n', 1), (b'', b'BF_VIDEO_ERROR:wrong\n', 1),
                        (b'', b'BF_VIDEO_ERROR:uid\n', 0)]:
            with self.subTest(blocked=blocked), patch.dict(qa.os.environ, env, clear=True), \
                    patch.object(qa, 'capture_adb_output_limited', side_effect=[probe, absent, blocked]) as guarded:
                with self.assertRaisesRegex(RuntimeError, 'negative probe'):
                    qa.read_private_video(device, uri, app, {}, video)
                self.assertEqual(guarded.call_count, 3)
        for blocked in [(b'x', b'BF_VIDEO_ERROR:path4\n', 1), (b'', b'BF_VIDEO_ERROR:wrong\n', 1),
                        (b'', b'BF_VIDEO_ERROR:path4\n', 0)]:
            evidence = {}
            with self.subTest(blocked=blocked), patch.dict(qa.os.environ, env, clear=True), \
                    patch.object(qa, 'capture_adb_output_limited', side_effect=[probe, absent, wrong_uid, blocked]) as guarded:
                with self.assertRaisesRegex(RuntimeError, 'negative probe'):
                    qa.read_private_video(device, uri, app, evidence, video)
                self.assertEqual(guarded.call_count, 4)
                self.assertEqual(evidence['negativeProbes'], {'wrongUid': True, 'wrongFile': False})

        with patch.dict(qa.os.environ, dict(env, GITHUB_EVENT_NAME='push'), clear=True), \
                patch.object(qa, 'capture_adb_output_limited') as forbidden:
            with self.assertRaises(RuntimeError):
                qa.read_private_video(device, uri, app, {}, video)
            forbidden.assert_not_called()
        with patch.dict(qa.os.environ, env, clear=True), patch.object(qa, 'capture_adb_output_limited') as forbidden:
            with self.assertRaises(RuntimeError):
                qa.read_private_video(device, uri, app, {}, dict(video, id='different'))
            forbidden.assert_not_called()
        with patch.dict(qa.os.environ, dict(env, BODY_FRAME_STORE_DEMO_FIXTURES='1'), clear=True), \
                patch.object(qa, 'capture_adb_output_limited') as forbidden:
            with self.assertRaisesRegex(RuntimeError, 'synthetic fixture'):
                qa.read_private_video(device, uri, app, {}, video)
            forbidden.assert_not_called()
        for pidof in [(b'', b'pidof failed', 2), (b'1234\n', b'', 0), (b'', b'', 0), (b'', b'error', 1)]:
            with self.subTest(pidof=pidof), patch.dict(qa.os.environ, env, clear=True), \
                    patch.object(qa, 'capture_adb_output_limited', side_effect=[probe, pidof]) as forbidden:
                with self.assertRaisesRegex(RuntimeError, 'process absence'):
                    qa.read_private_video(device, uri, app, {}, video)
                self.assertEqual(forbidden.call_count, 2)
        unsafe_evidence = {}
        with patch.dict(qa.os.environ, env, clear=True), patch.object(qa, 'capture_adb_output_limited') as forbidden:
            with self.assertRaises(ValueError):
                qa.read_private_video(device, uri.replace('/123-demo.mp4', '/../other.mp4'), app, unsafe_evidence, video)
            forbidden.assert_not_called()
            self.assertNotIn('persistedVideoUri', unsafe_evidence)

    def test_same_fd_capture_blocks_wrong_or_changing_sdk_before_transfer(self):
        app = '/data/data/com.haebi.photoguide'
        uri = 'file://' + app + '/files/made-videos/123-demo.mp4'
        with patch.object(qa, 'hosted_emulator_serial', return_value='emulator-5554'), \
                patch.object(qa, 'capture_adb_output_limited') as transfer:
            for expected, reported in [('27', '28'), ('28', '29'), ('26', '027'), ('28', ''),
                                       ('29', '28'), ('35', '36')]:
                device = Mock()
                device.shell.side_effect = [expected, reported]
                evidence = {}
                with self.subTest(expected=expected, reported=reported), \
                        patch.dict(qa.os.environ, {'EXPECTED_ANDROID_SDK': expected}, clear=True):
                    with self.assertRaisesRegex(RuntimeError, 'Android SDK'):
                        qa.read_private_video(device, uri, app, evidence)
                    self.assertEqual(evidence['status'], 'rejected')
                    device.run.assert_not_called()
            for sdk in (25, 29, 35, '28', 28.0):
                device = Mock()
                device.shell.return_value = str(sdk)
                with self.subTest(unsupported=sdk), patch.dict(qa.os.environ, {}, clear=True):
                    with self.assertRaisesRegex(RuntimeError, 'exact Android SDK'):
                        qa.read_same_fd_private_video(device, uri, app, {}, {}, sdk)
                    device.run.assert_not_called()
            device = Mock()
            device.shell.return_value = '27'
            with patch.dict(qa.os.environ, {'EXPECTED_ANDROID_SDK': '28'}, clear=True):
                with self.assertRaisesRegex(RuntimeError, 'SDK'):
                    qa.read_private_video(device, uri, app, {})
                device.run.assert_not_called()
            transfer.assert_not_called()

    def test_limited_adb_capture_stops_its_child_on_oversized_stdout(self):
        child = Mock()
        out = Mock(); err = Mock()
        out.fileno.return_value = 11
        err.fileno.return_value = 12
        child.stdout = out; child.stderr = err
        child.poll.return_value = None
        with patch.object(qa.subprocess, 'Popen', return_value=child), \
                patch.object(qa.select, 'select', return_value=([out], [], [])), \
                patch.object(qa.os, 'read', return_value=b'12345'):
            with self.assertRaisesRegex(RuntimeError, 'output bound'):
                qa.capture_adb_output_limited(['adb'], 4, 100, 10)
        child.kill.assert_called_once()
        out.close.assert_called_once()
        err.close.assert_called_once()

    def test_limited_adb_capture_stops_its_child_on_timeout(self):
        child = Mock()
        child.stdout = Mock(); child.stderr = Mock()
        child.poll.return_value = None
        with patch.object(qa.subprocess, 'Popen', return_value=child), \
                patch.object(qa.time, 'monotonic', side_effect=[0, 31]):
            with self.assertRaises(TimeoutError):
                qa.capture_adb_output_limited(['adb'], 4, 100, 30)
        child.kill.assert_called_once()

    def test_private_video_alias_is_allowed_only_after_device_resolves_both_directories(self):
        uri_dir = '/data/user/0/com.haebi.photoguide/files/made-videos'
        pwd_dir = '/data/data/com.haebi.photoguide/files/made-videos'
        device = Mock()
        device.shell.side_effect = ['35', '10123', uri_dir + '\n', uri_dir + '\n', uri_dir + '/123-demo.mp4\n']
        evidence = {}
        relative = qa.private_video_path('file://' + uri_dir + '/123-demo.mp4',
                                         '/data/data/com.haebi.photoguide', device, evidence)
        self.assertEqual(relative, 'files/made-videos/123-demo.mp4')
        self.assertEqual(device.shell.call_args_list, [
            call('getprop', 'ro.build.version.sdk'),
            call('run-as', qa.PACKAGE, 'id', '-u'),
            call('run-as', qa.PACKAGE, 'readlink', '-f', uri_dir),
            call('run-as', qa.PACKAGE, 'readlink', '-f', pwd_dir),
            call('run-as', qa.PACKAGE, 'readlink', '-f', pwd_dir + '/123-demo.mp4'),
        ])
        self.assertEqual(evidence['uriCanonicalDirectory'], uri_dir)
        self.assertEqual(evidence['appCanonicalDirectory'], uri_dir)
        self.assertEqual(evidence['canonicalFile'], uri_dir + '/123-demo.mp4')
        self.assertEqual(evidence['status'], 'verified-alias')

    def test_private_video_alias_rejects_unequal_outside_or_failed_device_resolution(self):
        app = '/data/data/com.haebi.photoguide'
        uri_dir = '/data/user/0/com.haebi.photoguide/files/made-videos'
        uri = 'file://' + uri_dir + '/123-demo.mp4'
        other = '/data/user/0/other/files/made-videos'
        cases = [
            ([uri_dir, other], ValueError),
            ([other, other], ValueError),
            ([uri_dir, ''], ValueError),
            ([uri_dir, uri_dir, '/data/user/0/other/video.mp4'], ValueError),
            ([uri_dir, uri_dir, uri_dir + '/other.mp4'], ValueError),
            ([uri_dir, qa.AdbTransportError('emulator disconnected')], qa.AdbTransportError),
            ([RuntimeError('readlink failed')], RuntimeError),
        ]
        for outputs, expected_error in cases:
            with self.subTest(outputs=outputs):
                device = Mock()
                device.shell.side_effect = ['35', '10123', *outputs]
                evidence = {}
                with self.assertRaises(expected_error):
                    qa.private_video_path(uri, app, device, evidence)
                self.assertEqual(evidence['status'], 'rejected')
                device.run.assert_not_called()

    def test_private_video_alias_rejects_unsafe_uris_and_app_roots_before_device_access(self):
        app = '/data/data/com.haebi.photoguide'
        root = '/data/user/0/com.haebi.photoguide/files/made-videos/'
        unsafe = [
            'https://example.com/video.mp4', 'file://host' + root + 'video.mp4',
            'file://' + root + 'video.mp4?x=1', 'file://' + root + 'video.mp4?',
            'file://' + root + 'video.mp4#fragment', 'file://' + root + 'video.mp4#',
            'file://' + root + '../video.mp4', 'file://' + root + '%2e%2e/video.mp4',
            'file://' + root + 'nested/video.mp4', 'file://' + root + 'video.mp4/extra',
            'file:///data/user/0/com.haebi.photoguide.other/files/made-videos/video.mp4',
            'file:///data/user/0/other/files/made-videos/video.mp4',
            'file://' + root + 'video.mp4\n',
        ]
        for uri in unsafe:
            with self.subTest(uri=uri):
                device = Mock()
                with self.assertRaises(ValueError):
                    qa.private_video_path(uri, app, device, {})
                device.shell.assert_not_called()
                device.run.assert_not_called()
        device = Mock()
        with self.assertRaises(ValueError):
            qa.private_video_path('file:///data/data/other/files/made-videos/video.mp4',
                                  '/data/data/other', device, {})
        device.shell.assert_not_called()

    @patch.dict(qa.os.environ, {'EXPECTED_ANDROID_SDK': '35'})
    def test_video_bytes_are_read_only_after_private_alias_and_file_are_verified(self):
        app = '/data/data/com.haebi.photoguide'
        uri_dir = '/data/user/0/com.haebi.photoguide/files/made-videos'
        uri = 'file://' + uri_dir + '/123-demo.mp4'
        for sdk in ('29', '35'):
            with self.subTest(sdk=sdk), patch.dict(qa.os.environ, {'EXPECTED_ANDROID_SDK': sdk}):
                device = Mock()
                device.shell.side_effect = [sdk, sdk, '10123', uri_dir, uri_dir, uri_dir + '/123-demo.mp4']
                device.run.return_value = b'synthetic-mp4-bytes'
                evidence = {}
                self.assertEqual(qa.read_private_video(device, uri, app, evidence), b'synthetic-mp4-bytes')
                device.run.assert_called_once_with('exec-out', 'run-as', qa.PACKAGE, 'cat',
                                                  'files/made-videos/123-demo.mp4', binary=True)
                self.assertEqual(evidence['status'], 'verified-alias')
                self.assertEqual(evidence['androidSdk'], int(sdk))

        rejected = Mock()
        rejected.shell.side_effect = ['35', '35', '10123', uri_dir, '/data/user/0/other/files/made-videos']
        evidence = {}
        with self.assertRaises(ValueError):
            qa.read_private_video(rejected, uri, app, evidence)
        rejected.run.assert_not_called()
        self.assertEqual(evidence['status'], 'rejected')
        self.assertEqual(evidence['uriCanonicalDirectory'], uri_dir)
        self.assertEqual(evidence['appCanonicalDirectory'], '/data/user/0/other/files/made-videos')
        self.assertIn('error', evidence)

    def test_same_fd_metadata_is_diagnostic_only_and_never_runs_readlink_or_cat(self):
        for sdk in (26, 27, 28):
            with self.subTest(sdk=sdk):
                self._check_same_fd_diagnostic(sdk)

    def _check_same_fd_diagnostic(self, sdk):
        app = '/data/data/com.haebi.photoguide'
        uri_dir = '/data/user/0/com.haebi.photoguide/files/made-videos'
        uri = 'file://' + uri_dir + '/123-demo.mp4'
        device = Mock()
        device.prefix = ['adb', '-s', 'emulator-5554']
        def shell(*args, **kwargs):
            if args == ('getprop', 'ro.kernel.qemu'): return '1'
            if args == ('getprop', 'ro.build.version.sdk'): return str(sdk)
            if args == ('run-as', qa.PACKAGE, 'id', '-u'): return '10123'
            if args[:4] == ('run-as', qa.PACKAGE, 'ls', '-ld'):
                return ('-rw-------' if args[-1].endswith('.mp4') else 'drwx------') + ' 1 10123 10123 1 synthetic\n'
            if args[:4] == ('run-as', qa.PACKAGE, 'stat', '-c'):
                mode = '8180' if args[-1].endswith('.mp4') else '41c0'
                return '12:345:' + mode + ':10123:1:4096\n'
            if args[:4] == ('run-as', qa.PACKAGE, 'sh', '-c'):
                self.assertEqual(args[5:], ('qa-fd-diagnostic', uri_dir + '/123-demo.mp4', './files/made-videos/123-demo.mp4'))
                self.assertEqual(kwargs.get('timeout'), 10)
                self.assertIn('readlink "/proc/$$/fd/3"', args[4])
                self.assertIn('readlink "/proc/$$/fd/4"', args[4])
                self.assertIn('readlink /proc/self/fd/0 <&3', args[4])
                self.assertIn('readlink /proc/self/fd/0 <&4', args[4])
                self.assertIn("stat -L -c '%d:%i'", args[4])
                self.assertNotIn('readlink -f', args[4])
                self.assertNotIn('cat ', args[4])
                path = uri_dir + '/123-demo.mp4'
                values = [('parent3Link', path), ('parent4Link', path), ('parent3Stat', '12:345'),
                          ('parent4Stat', '12:345'), ('stdin3Link', path), ('stdin4Link', path),
                          ('stdin3Stat', '12:345'), ('stdin4Stat', '12:345')]
                return '10123\n' + ''.join(value + '\nBF_' + label + ':0\n' for label, value in values)
            raise AssertionError(f'unexpected command {args!r}')
        device.shell.side_effect = shell
        evidence = {}
        probe = subprocess.CompletedProcess([], 37, b'BF\x00\n\r\xff', b'BF_QA_STDERR\n')
        with patch.object(qa.subprocess, 'run', return_value=probe) as run:
            with self.assertRaisesRegex(RuntimeError, f'API {sdk}.*unverified'):
                qa.private_video_path(uri, app, device, evidence)
        self.assertEqual(run.call_count, 1)
        self.assertEqual(run.call_args.args[0][:5], ['adb', '-s', 'emulator-5554', 'shell', '-T'])
        self.assertEqual(evidence['status'], 'rejected')
        self.assertEqual(evidence['androidSdk'], sdk)
        self.assertEqual(evidence['appUid'], 10123)
        diagnostic = evidence['metadataDiagnostic']
        self.assertEqual(diagnostic['status'], 'completed')
        self.assertFalse(diagnostic['authorizesRead'])
        self.assertEqual({entry['scope'] for entry in diagnostic['entries']}, {'uri', 'app', 'relative'})
        self.assertTrue(any(entry['component'] == 'file' and entry['operation'] == 'stat' and entry['status'] == 'ok'
                            for entry in diagnostic['entries']))
        self.assertEqual(diagnostic['fdEvidence']['status'], 'observed')
        self.assertFalse(diagnostic['fdEvidence']['authorizesRead'])
        self.assertTrue(all(diagnostic['adbShellProbe'][key] for key in ('binaryStdout', 'stderrSeparated', 'exitCodePreserved')))
        self.assertFalse(any('readlink' in call.args for call in device.shell.call_args_list))
        device.run.assert_not_called()

    @patch.dict(qa.os.environ, {'EXPECTED_ANDROID_SDK': '35'})
    def test_metadata_does_not_follow_symlinks_or_failed_parent_and_preserves_original_error(self):
        app = '/data/data/com.haebi.photoguide'
        uri_root = '/data/user/0/com.haebi.photoguide'
        uri = 'file://' + uri_root + '/files/made-videos/123-demo.mp4'
        device = Mock()
        def shell(*args, **kwargs):
            if args == ('getprop', 'ro.kernel.qemu'): return '1'
            if args == ('getprop', 'ro.build.version.sdk'): return '35'
            if args == ('run-as', qa.PACKAGE, 'id', '-u'): return '10123'
            if args[:3] == ('run-as', qa.PACKAGE, 'readlink'): raise RuntimeError('original realpath failure')
            if args[:4] == ('run-as', qa.PACKAGE, 'ls', '-ld'):
                if args[-1] == uri_root + '/files': return 'lrwxrwxrwx 1 10123 10123 4 files -> elsewhere\n'
                if args[-1] == app + '/files': raise RuntimeError('metadata denied')
                return ('-rw-------' if args[-1].endswith('.mp4') else 'drwx------') + ' 1 10123 10123 1 synthetic\n'
            if args[:4] == ('run-as', qa.PACKAGE, 'stat', '-c'): return '12:345:41c0:10123:1:4096\n'
            raise AssertionError(f'unexpected command {args!r}')
        device.shell.side_effect = shell
        evidence = {}
        with self.assertRaisesRegex(RuntimeError, 'original realpath failure'):
            qa.read_private_video(device, uri, app, evidence)
        self.assertEqual(evidence['status'], 'rejected')
        entries = evidence['metadataDiagnostic']['entries']
        self.assertTrue(any(entry['scope'] == 'uri' and entry['component'] == 'videos' and entry['status'] == 'skipped' for entry in entries))
        self.assertTrue(any(entry['scope'] == 'app' and entry['component'] == 'files' and entry['status'] == 'error' for entry in entries))
        checked = [call.args[-1] for call in device.shell.call_args_list if len(call.args) >= 4 and call.args[2] in ('ls', 'stat')]
        self.assertFalse(any(path.startswith(uri_root + '/files/') for path in checked))
        self.assertFalse(any(path.startswith(app + '/files/') for path in checked))
        self.assertEqual(evidence['metadataDiagnostic']['fdEvidence']['status'], 'skipped')
        self.assertFalse(any(call.args[:4] == ('run-as', qa.PACKAGE, 'sh', '-c') for call in device.shell.call_args_list))
        device.run.assert_not_called()

    def test_fd_metadata_failure_stays_incomplete_and_never_reads_video(self):
        app = '/data/data/com.haebi.photoguide'
        uri = 'file:///data/user/0/com.haebi.photoguide/files/made-videos/123-demo.mp4'
        device = Mock()
        device.prefix = ['adb', '-s', 'emulator-5554']
        def shell(*args, **kwargs):
            if args == ('getprop', 'ro.kernel.qemu'): return '1'
            if args == ('getprop', 'ro.build.version.sdk'): return '26'
            if args == ('run-as', qa.PACKAGE, 'id', '-u'): return '10123'
            if args[:4] == ('run-as', qa.PACKAGE, 'ls', '-ld'):
                return ('-rw-------' if args[-1].endswith('.mp4') else 'drwx------') + ' 1 10123 10123 1 synthetic\n'
            if args[:4] == ('run-as', qa.PACKAGE, 'stat', '-c'):
                return '12:345:' + ('8180' if args[-1].endswith('.mp4') else '41c0') + ':10123:1:4096\n'
            if args[:4] == ('run-as', qa.PACKAGE, 'sh', '-c'):
                raise RuntimeError('exited 73: unsafe path must not be logged')
            raise AssertionError(f'unexpected command {args!r}')
        device.shell.side_effect = shell
        evidence = {}
        probe = subprocess.CompletedProcess([], 37, b'BF\x00\n\r\xff', b'BF_QA_STDERR\n')
        with patch.object(qa.subprocess, 'run', return_value=probe):
            with self.assertRaisesRegex(RuntimeError, 'API 26.*unverified'):
                qa.private_video_path(uri, app, device, evidence)
        diagnostic = evidence['metadataDiagnostic']
        self.assertEqual(diagnostic['status'], 'incomplete')
        self.assertEqual(diagnostic['fdEvidence']['status'], 'incomplete')
        self.assertEqual(diagnostic['fdEvidence']['exitCode'], 73)
        self.assertNotIn('unsafe path', json.dumps(diagnostic))
        device.run.assert_not_called()

    def test_metadata_diagnostic_requires_qemu_and_matching_sdk_uid_without_path_access(self):
        uri_root = '/data/user/0/com.haebi.photoguide'
        app = '/data/data/com.haebi.photoguide'
        cases = [(['0'], 'skipped'), ([''], 'skipped'), (['1', '35'], 'skipped'),
                 (['1', '26', '0'], 'skipped'), ([qa.AdbTransportError('offline')], 'interrupted')]
        for outputs, expected in cases:
            with self.subTest(outputs=outputs):
                device = Mock()
                device.shell.side_effect = outputs
                evidence = {}
                qa.collect_private_video_metadata(device, uri_root, app, '123-demo.mp4', 10123, 26, evidence)
                self.assertEqual(evidence['metadataDiagnostic']['status'], expected)
                self.assertFalse(any(call.args[2:3] in [('ls',), ('stat',), ('sh',)] for call in device.shell.call_args_list))
                device.run.assert_not_called()

    def test_fd_diagnostic_independently_rejects_untrusted_target_and_non_emulator(self):
        app = '/data/data/com.haebi.photoguide'
        uri_root = '/data/user/0/com.haebi.photoguide'
        device = Mock()
        diagnostic = {'entries': []}
        qa.collect_private_video_fd_metadata(device, uri_root, app, '../other.mp4', 10123, 26, diagnostic)
        self.assertEqual(diagnostic['fdEvidence']['status'], 'skipped')
        self.assertEqual(diagnostic['status'], 'incomplete')
        device.shell.assert_not_called()
        device.run.assert_not_called()

        device = Mock()
        device.shell.return_value = '0'
        diagnostic = {'entries': []}
        qa.collect_private_video_fd_metadata(device, uri_root, app, '123-demo.mp4', 10123, 26, diagnostic)
        self.assertEqual(diagnostic['fdEvidence']['status'], 'skipped')
        self.assertEqual(diagnostic['status'], 'incomplete')
        device.shell.assert_called_once_with('getprop', 'ro.kernel.qemu')
        device.run.assert_not_called()

    def test_fd_parent_and_stdin_results_remain_separate_when_parent_link_fails(self):
        app = '/data/data/com.haebi.photoguide'
        uri_root = '/data/user/0/com.haebi.photoguide'
        path = uri_root + '/files/made-videos/123-demo.mp4'
        entries = []
        for component in ('root', 'files', 'videos', 'file'):
            for scope in ('uri', 'app', 'relative'):
                entries.append(dict(scope=scope, component=component, operation='ls', status='ok',
                                    output=('-rw-------' if component == 'file' else 'drwx------') + ' synthetic'))
                entries.append(dict(scope=scope, component=component, operation='stat', status='ok',
                                    output='12:345:' + ('8180' if component == 'file' else '41c0') + ':10123:1:4096'))
        device = Mock()
        device.prefix = ['adb', '-s', 'emulator-5554']
        def shell(*args, **kwargs):
            if args == ('getprop', 'ro.kernel.qemu'): return '1'
            if args == ('getprop', 'ro.build.version.sdk'): return '26'
            if args == ('run-as', qa.PACKAGE, 'id', '-u'): return '10123'
            if args[:4] == ('run-as', qa.PACKAGE, 'sh', '-c'):
                values = [('parent3Link', None), ('parent4Link', path), ('parent3Stat', '12:345'),
                          ('parent4Stat', '12:345'), ('stdin3Link', path), ('stdin4Link', path),
                          ('stdin3Stat', '12:345'), ('stdin4Stat', '12:345')]
                return '10123\n' + ''.join((value + '\n' if value else '') + 'BF_' + label + (':0\n' if value else ':1\n') for label, value in values)
            raise AssertionError(f'unexpected command {args!r}')
        device.shell.side_effect = shell
        diagnostic = {'status': 'completed', 'entries': entries}
        probe = subprocess.CompletedProcess([], 37, b'BF\x00\n\r\xff', b'BF_QA_STDERR\n')
        with patch.object(qa.subprocess, 'run', return_value=probe):
            qa.collect_private_video_fd_metadata(device, uri_root, app, '123-demo.mp4', 10123, 26, diagnostic)
        self.assertEqual(diagnostic['status'], 'incomplete')
        self.assertEqual(diagnostic['fdEvidence']['results']['parent3Link']['status'], 'error')
        self.assertEqual(diagnostic['fdEvidence']['results']['stdin3Link']['value'], path)
        device.run.assert_not_called()

    def test_adb_binary_probe_failure_blocks_fd_and_reports_each_capability(self):
        app = '/data/data/com.haebi.photoguide'
        uri_root = '/data/user/0/com.haebi.photoguide'
        entries = []
        for component in ('root', 'files', 'videos', 'file'):
            for scope in ('uri', 'app', 'relative'):
                entries.append(dict(scope=scope, component=component, operation='ls', status='ok',
                                    output=('-rw-------' if component == 'file' else 'drwx------') + ' synthetic'))
                entries.append(dict(scope=scope, component=component, operation='stat', status='ok',
                                    output='12:345:' + ('8180' if component == 'file' else '41c0') + ':10123:1:4096'))
        cases = [(b'BF\x00\r\n\r\xff', b'BF_QA_STDERR\n', 37, 'binaryStdout'),
                 (b'BF\x00\n\r\xff', b'wrong', 37, 'stderrSeparated'),
                 (b'BF\x00\n\r\xffBF_QA_STDERR\n', b'BF_QA_STDERR\n', 37, 'stderrSeparated'),
                 (b'BF\x00\n\r\xff', b'BF_QA_STDERR\n', 0, 'exitCodePreserved')]
        for stdout, stderr, code, failed_key in cases:
            with self.subTest(failed_key=failed_key):
                device = Mock()
                device.prefix = ['adb', '-s', 'emulator-5554']
                def shell(*args):
                    if args == ('getprop', 'ro.kernel.qemu'): return '1'
                    if args == ('getprop', 'ro.build.version.sdk'): return '26'
                    if args == ('run-as', qa.PACKAGE, 'id', '-u'): return '10123'
                    raise AssertionError(f'unexpected command {args!r}')
                device.shell.side_effect = shell
                diagnostic = {'status': 'completed', 'entries': entries}
                probe = subprocess.CompletedProcess([], code, stdout, stderr)
                with patch.object(qa.subprocess, 'run', return_value=probe):
                    qa.collect_private_video_fd_metadata(device, uri_root, app, '123-demo.mp4', 10123, 26, diagnostic)
                self.assertEqual(diagnostic['status'], 'incomplete')
                self.assertFalse(diagnostic['adbShellProbe'][failed_key])
                self.assertEqual(diagnostic['fdEvidence']['status'], 'skipped')
                self.assertFalse(any(call.args[:4] == ('run-as', qa.PACKAGE, 'sh', '-c') for call in device.shell.call_args_list))
                device.run.assert_not_called()

    @patch.dict(qa.os.environ, {}, clear=True)
    def test_invalid_sdk_or_app_uid_blocks_all_path_access(self):
        app = '/data/data/com.haebi.photoguide'
        uri = 'file:///data/user/0/com.haebi.photoguide/files/made-videos/123-demo.mp4'
        for outputs in ([''], ['35', ''], ['26', '0'], ['garbled']):
            with self.subTest(outputs=outputs):
                device = Mock()
                device.shell.side_effect = outputs
                evidence = {}
                with self.assertRaises(RuntimeError):
                    qa.read_private_video(device, uri, app, evidence)
                self.assertEqual(evidence['status'], 'rejected')
                self.assertFalse(any('readlink' in call.args or 'stat' in call.args or 'ls' in call.args
                                     for call in device.shell.call_args_list))
                device.run.assert_not_called()

    @patch.dict(qa.os.environ, {'EXPECTED_ANDROID_SDK': '35'})
    def test_disconnected_adb_does_not_attempt_metadata_diagnostics(self):
        app = '/data/data/com.haebi.photoguide'
        uri = 'file:///data/user/0/com.haebi.photoguide/files/made-videos/123-demo.mp4'
        device = Mock()
        device.shell.side_effect = ['35', '35', '10123', qa.AdbTransportError('emulator disconnected')]
        evidence = {}
        with self.assertRaises(qa.AdbTransportError):
            qa.read_private_video(device, uri, app, evidence)
        self.assertEqual(evidence['metadataDiagnostic']['status'], 'skipped')
        self.assertEqual(device.shell.call_count, 4)
        device.run.assert_not_called()

    def test_synthetic_path_diagnostic_logging_omits_unvalidated_values(self):
        import contextlib
        import io
        unvalidated = {'persistedVideoUri': 'file:///data/user/0/other/private.mp4'}
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            qa.print_video_path_evidence(unvalidated)
        self.assertEqual(output.getvalue(), '')
        unvalidated.update(pathSyntaxValidated=True, appPrivateDirectory='/data/data/com.haebi.photoguide')
        with contextlib.redirect_stdout(output):
            qa.print_video_path_evidence(unvalidated)
        self.assertEqual(output.getvalue(), '')
        validated = {'pathSyntaxValidated': True, 'appPrivateDirectory': '/data/data/com.haebi.photoguide', 'persistedVideoUri': 'file:///data/data/com.haebi.photoguide/files/made-videos/123-demo.mp4', 'status': 'rejected'}
        with contextlib.redirect_stdout(output):
            qa.print_video_path_evidence(validated)
        self.assertEqual(json.loads(output.getvalue().split(': ', 1)[1]), validated)

    def test_native_probe_requires_expected_codec_dimensions_frames_and_duration(self):
        probe = {'streams': [{'codec_type': 'video', 'codec_name': 'h264', 'width': 720, 'height': 960, 'nb_read_frames': '9'}], 'format': {'duration': '0.300'}}
        self.assertEqual(qa.validate_video_probe(probe)['duration'], 0.3)
        for key, value in [('codec_name', 'mpeg4'), ('width', 1080), ('nb_read_frames', '1')]:
            broken = {'streams': [dict(probe['streams'][0], **{key: value})], 'format': probe['format']}
            with self.assertRaises(ValueError):
                qa.validate_video_probe(broken)
        with self.assertRaises(ValueError):
            qa.validate_video_probe({'streams': probe['streams'], 'format': {'duration': '0'}})

    def test_fixture_markers_distinguish_every_photo_and_reject_blank_or_stale_pixels(self):
        for index in (1, 2, 3):
            pixels = qa.pattern_rgb(index, 120, 160)
            self.assertEqual(len(pixels), 120*160*3)
            self.assertEqual(qa.validate_marker_pixels(pixels, 120, 160, index)['photo'], index)
        for pixels, index in [(bytes(120*160*3), 1), (qa.pattern_rgb(1,120,160), 2)]:
            with self.assertRaises(ValueError):
                qa.validate_marker_pixels(pixels,120,160,index)

    def test_native_probe_requires_exact_frame_count_and_one_frame_duration_tolerance(self):
        stream = {'codec_type':'video','codec_name':'h264','width':720,'height':960}
        for frames, duration in [(None, '0.3'), ('N/A','0.3'), ('9','0.9'), ('9','0.2')]:
            with self.assertRaises(ValueError):
                qa.validate_video_probe({'streams':[dict(stream,nb_read_frames=frames)],'format':{'duration':duration}})

    def test_export_terminal_waits_for_real_feedback_instead_of_accepting_initial_idle_button(self):
        idle='<hierarchy><node text="영상 만들기"/></hierarchy>'
        busy='<hierarchy><node text="영상 만드는 중 5%"/></hierarchy>'
        terminal='<hierarchy><node text="사진 원본을 확인하지 못했습니다"/><node text="영상 만들기"/></hierarchy>'
        device=Mock()
        device.dump.side_effect=[idle,busy,terminal]
        with patch.object(qa.time,'monotonic',side_effect=[0,1,2,3]),patch.object(qa.time,'sleep'):
            result=qa.wait_export_terminal(device,['사진 원본을 확인하지 못했습니다'],seconds=10)
        self.assertIn('사진 원본을 확인하지 못했습니다',result)
        self.assertEqual(device.dump.call_count,3)

    def test_project_reminder_requires_scroll_to_real_control_not_an_initial_visible_marker(self):
        device=Mock()
        qa.open_project_reminder(device)
        self.assertEqual(device.ready.call_args_list, [call(['QA 데모','기록']), call(['기록 달성률', '촬영 알림'])])
        self.assertEqual(device.tap.call_args_list, [call('통계'),call('프로젝트 촬영 알림 설정',search='below')])

    def test_expected_native_failures_must_not_change_videos_or_guest_quota(self):
        before={'travel-frame.videos.v1':'[]'}
        self.assertTrue(qa.no_export_side_effects(before,dict(before))['guestQuotaUnchanged'])
        for after in [dict(before,guestWeeklyVideoExportUsage='{"count":1}'),{'travel-frame.videos.v1':'[{"id":"unexpected"}]'}]:
            with self.assertRaises(ValueError):qa.no_export_side_effects(before,after)

    def test_declared_frame_count_cannot_replace_counted_decoded_frames(self):
        with self.assertRaises(ValueError):
            qa.validate_video_probe({'streams':[{'codec_type':'video','codec_name':'h264','width':720,'height':960,'nb_frames':'9'}],'format':{'duration':'0.3'}})

    def test_export_action_never_falls_back_to_nonclickable_containing_header(self):
        header='<hierarchy><node clickable="false" enabled="true" bounds="[0,0][720,1600]"><node text="변화 영상 만들기" clickable="false" enabled="true" bounds="[140,84][580,188]"/></node></hierarchy>'
        with self.assertRaises(RuntimeError):qa.target_bounds(header,'영상 만들기')
        valid=header.replace('</hierarchy>','<node content-desc="영상 만들기" clickable="true" enabled="true" bounds="[32,1200][688,1296]"/></hierarchy>')
        self.assertEqual(qa.target_bounds(valid,'영상 만들기',viewport=(0,48,720,1504)),(360,1248))

    def test_action_rejects_nonactionable_exact_label_disabled_ancestor_and_offscreen_bounds(self):
        for content in ['<node text="영상 만들기" clickable="false" enabled="true" bounds="[0,0][100,100]"/>',
                        '<node clickable="true" enabled="false" bounds="[0,0][100,100]"><node text="영상 만들기" enabled="true" bounds="[1,1][99,99]"/></node>',
                        '<node content-desc="영상 만들기" clickable="true" enabled="true" bounds="[10,1550][600,1700]"/>']:
            with self.assertRaises(RuntimeError):qa.target_bounds('<hierarchy>'+content+'</hierarchy>','영상 만들기',viewport=(0,48,720,1504))

    def test_summary_accessibility_labels_require_explicit_field_matching(self):
        xml='<hierarchy><node content-desc="사진 간격, 0.1초  ›" clickable="true" enabled="true" bounds="[20,100][700,196]"/></hierarchy>'
        with self.assertRaises(RuntimeError):qa.target_bounds(xml,'사진 간격')
        self.assertEqual(qa.target_bounds(xml,'사진 간격',match='summary'),(360,148))

    def test_modal_action_retries_one_missed_tap_only_after_absent_postcondition(self):
        absent='<hierarchy><node text="page"/></hierarchy>'
        present='<hierarchy><node text="MODAL"/></hierarchy>'
        device=qa.Device();device.dump=Mock(side_effect=[absent,absent,absent]);device.tap=Mock()
        device.ready=Mock(side_effect=[RuntimeError('first tap missed'),present])
        self.assertEqual(device.open_control('settings',['MODAL']),present)
        self.assertEqual(device.tap.call_count,2)

    def test_modal_action_does_not_repeat_if_postcondition_appears_after_timeout(self):
        absent='<hierarchy><node text="page"/></hierarchy>'
        present='<hierarchy><node text="MODAL"/></hierarchy>'
        device=qa.Device();device.dump=Mock(side_effect=[absent,present]);device.tap=Mock()
        device.ready=Mock(side_effect=RuntimeError('animation delayed'))
        self.assertEqual(device.open_control('settings',['MODAL']),present)
        self.assertEqual(device.tap.call_count,1)

    def test_waits_for_project_focus_before_sending_any_keys(self):
        pending = '<hierarchy><node class="android.widget.EditText" focused="false"/></hierarchy>'
        focused = ('<hierarchy><node class="android.widget.EditText" content-desc="프로젝트 이름" '
                   'focused="true" text="새 프로젝트"/></hierarchy>')
        device = Mock()
        device.dump.side_effect = [pending, focused, focused.replace('새 프로젝트', 'QA')]
        with patch.object(qa.time, 'sleep'):
            self.assertTrue(qa.replace_focused_input(device, 'QA')['inputExactlySet'])
        self.assertEqual([c[0] for c in device.mock_calls], ['dump', 'dump', 'shell', 'shell', 'shell', 'dump'])

    def test_project_focus_can_be_transiently_absent_after_typing_without_replaying_input(self):
        initial = ('<hierarchy><node class="android.widget.EditText" content-desc="프로젝트 이름" '
                   'focused="true" text="새 프로젝트"/></hierarchy>')
        exact = initial.replace('새 프로젝트', 'QA')
        unfocused = exact.replace('focused="true"', 'focused="false"')
        wrong = exact.replace('프로젝트 이름', '목표 기록 수')
        for snapshots, expected_reads, success in [
            ([unfocused, unfocused, exact], 4, True),
            ([unfocused, unfocused, unfocused], 4, False),
            ([wrong, exact], 2, False),
        ]:
            with self.subTest(snapshots=snapshots), patch.object(qa.time, 'sleep'):
                device = Mock()
                device.dump.side_effect = [initial, *snapshots]
                if success:
                    self.assertTrue(qa.replace_focused_input(device, 'QA')['inputExactlySet'])
                else:
                    with self.assertRaisesRegex(RuntimeError, 'not focused'):
                        qa.replace_focused_input(device, 'QA')
                self.assertEqual(device.dump.call_count, expected_reads)
                self.assertEqual([c.args for c in device.shell.call_args_list], [
                    ('input', 'keyevent', 'KEYCODE_MOVE_END'),
                    ('input', 'keyevent', *(['KEYCODE_DEL'] * 40)),
                    ('input', 'text', 'QA'),
                ])

    def test_no_keyboard_events_without_project_focus(self):
        for field, reads in [('<node class="android.widget.EditText" focused="false"/>', 4),
                             ('<node class="android.widget.EditText" focused="true" content-desc="목표 기록 수"/>', 1)]:
            device = Mock()
            device.dump.return_value = '<hierarchy>' + field + '</hierarchy>'
            with self.subTest(field=field), patch.object(qa.time, 'sleep'), self.assertRaisesRegex(RuntimeError, 'not focused'):
                qa.replace_focused_input(device, 'QA')
            self.assertEqual(device.dump.call_count, reads)
            device.shell.assert_not_called()

    def test_focused_input_is_cleared_with_move_end_and_forty_delete_events(self):
        initial='<hierarchy><node class="android.widget.EditText" focused="true" text="새 프로젝트"/></hierarchy>'
        exact='<hierarchy><node class="android.widget.EditText" focused="true" text="QA_keyboard_large_font"/></hierarchy>'
        device=Mock();device.dump=Mock(side_effect=[initial,exact])
        result=qa.replace_focused_input(device,'QA_keyboard_large_font')
        self.assertTrue(result['inputExactlySet'])
        self.assertEqual(device.shell.call_args_list[0].args,('input','keyevent','KEYCODE_MOVE_END'))
        self.assertEqual(device.shell.call_args_list[1].args,('input','keyevent',*(['KEYCODE_DEL']*40)))
        chunks = [action.args[2] for action in device.shell.call_args_list if action.args[:2] == ('input', 'text')]
        self.assertEqual(''.join(chunks), 'QA_keyboard_large_font')

    def test_keyboard_preserves_full_name_when_long_input_events_expire(self):
        class SlowInput:
            text = ''

            def shell(self, command, mode, *args):
                if (command, mode) == ('input', 'text'):
                    # Android 11 dropped every remaining event after QA_keyboard_lar.
                    self.text += args[0][:15]

            def dump(self):
                return (f'<hierarchy><node class="android.widget.EditText" focused="true" '
                        f'text="{self.text}"/></hierarchy>')

        device = SlowInput()
        qa.replace_focused_input(device, 'QA_keyboard_large_font')
        self.assertEqual(device.text, 'QA_keyboard_large_font')

    def test_truncated_keyboard_name_is_still_rejected(self):
        device = Mock()
        device.dump.return_value = '<hierarchy><node class="android.widget.EditText" focused="true" text="QA_keyboard_lar"/></hierarchy>'
        with self.assertRaisesRegex(RuntimeError, 'did not exactly match'), patch.object(qa.time, 'sleep'):
            qa.replace_focused_input(device, 'QA_keyboard_large_font')

    def test_focused_input_rejects_retained_default_prefix(self):
        xml='<hierarchy><node class="android.widget.EditText" focused="true" text="새 프로젝트QA_keyboard_large_font"/></hierarchy>'
        device=Mock();device.dump=Mock(return_value=xml)
        with self.assertRaises(RuntimeError):qa.replace_focused_input(device,'QA_keyboard_large_font')

    def test_keyboard_entry_uses_guarded_sheet_open_before_editing(self):
        device=Mock()
        device.ready.return_value='<hierarchy><node class="android.widget.EditText" bounds="[0,70][720,170]"/></hierarchy>'
        device.shell.return_value='mInputShown=true'
        with patch.object(qa,'replace_focused_input',return_value={}),patch.object(qa.time,'sleep'):
            self.assertTrue(qa.creation_keyboard(device)['keyboardShown'])
        device.open_control.assert_called_once_with('새 프로젝트 만들기',['프로젝트 이름','목표 기록 수'])
        device.tap.assert_not_called()

    def test_creation_submission_requires_exact_persisted_name(self):
        import json
        device=Mock();device.storage.return_value={'body-frame.projects.v1':json.dumps([{'name':'새 프로젝트QA_keyboard_large_font'}])}
        with patch.object(qa,'record_ime_visibility',return_value={'visible':True,'source':'window-insets'}):
            with self.assertRaisesRegex(RuntimeError,'did not persist'):qa.creation_submit(device)
        device.activate.assert_called_once_with('프로젝트 만들기',prequery=False)

    def test_android_12l_display_edges_require_a_fully_visible_control(self):
        state=('  InsetsSource type=ITYPE_STATUS_BAR frame=[0,0][824,48] visible=true\n'
               '  InsetsSource type=ITYPE_NAVIGATION_BAR frame=[0,1800][824,1832] visible=true\n')
        viewport=qa.usable_viewport(824,1832,320,state)
        self.assertEqual(viewport,(0,48,824,1800))
        xml='<hierarchy><node content-desc="영상 만들기" clickable="true" enabled="true" bounds="[32,1704][792,1800]"/></hierarchy>'
        self.assertEqual(qa.target_bounds(xml,'영상 만들기',viewport=viewport),(412,1752))
        with self.assertRaises(qa.ControlOutsideViewport):
            qa.target_bounds(xml.replace('1800','1801'),'영상 만들기',viewport=viewport)
        api29='InsetsSource type=TYPE_SIDE_BAR_1 frame=[0,1504][720,1600] visible=true'
        self.assertEqual(qa.usable_viewport(720,1600,320,api29),(0,48,720,1504))
        for bad in (state.replace('visible=true','visible=false'), state.replace(' visible=true',''),
                    state.replace('824,1832','823,1832'), state.replace('ITYPE_NAVIGATION_BAR','ITYPE_EXTRA_NAVIGATION_BAR'),
                    state + state.replace('1800','1784')):
            with self.subTest(state=bad):
                self.assertEqual(qa.usable_viewport(824,1832,320,bad),(0,48,824,1784))

    def test_viewport_uses_observed_gesture_bar_instead_of_three_button_assumption(self):
        state='InsetsSource: {mType=statusBars mFrame=[0,0][720,48] mVisible=true}\nInsetsSource: {mType=navigationBars mFrame=[0,1552][720,1600] mVisible=true}'
        self.assertEqual(qa.usable_viewport(720,1600,320,state),(0,48,720,1552))
        xml='<hierarchy><node content-desc="적용" clickable="true" enabled="true" bounds="[372,1456][688,1552]"/></hierarchy>'
        self.assertEqual(qa.target_bounds(xml,'적용',viewport=qa.usable_viewport(720,1600,320,state)),(530,1504))

    def test_fresh_muxer_gate_requires_marker_current_pid_and_fresh_ready_sequence(self):
        line=lambda pid,tag,text:f'11-03 03:45:26.264 {pid} 9744 D {tag}: {text}\n'
        old=line(8522,'ViewRecorder','Session vr_1_same ready')+line(8522,'ViewRecorder','Muxer started for session vr_1_same')
        marker=line(9999,'BodyFrameQA','UNIQUE_BEGIN')
        fresh=line(8522,'CCodec','allocate(c2.android.avc.encoder)')+line(8522,'ViewRecorder','Session vr_1_same ready')+line(8522,'ViewRecorder','Muxer started for session vr_1_same')
        self.assertIsNone(qa.fresh_muxer_evidence(old+marker,8522,'UNIQUE_BEGIN'))
        self.assertEqual(qa.fresh_muxer_evidence(old+marker+fresh,8522,'UNIQUE_BEGIN')['session'],'vr_1_same')
        self.assertIsNone(qa.fresh_muxer_evidence(marker+fresh,1234,'UNIQUE_BEGIN'))
        self.assertIsNone(qa.fresh_muxer_evidence(marker+fresh+line(8522,'ViewRecorder','Finishing session vr_1_same (90 frames)'),8522,'UNIQUE_BEGIN'))

    def test_native_option_footer_must_be_fully_visible_and_scroll_container_present(self):
        xml='<hierarchy><node class="android.widget.ScrollView" package="com.haebi.photoguide"/><node content-desc="취소" clickable="true" enabled="true" bounds="[32,1456][348,1552]"/><node content-desc="적용" clickable="true" enabled="true" bounds="[372,1456][688,1552]"/></hierarchy>'
        self.assertTrue(qa.option_sheet_evidence(xml,(0,48,720,1552))['footerFullyVisible'])
        with self.assertRaises(RuntimeError):qa.option_sheet_evidence(xml.replace('[372,1456][688,1552]','[372,1563][688,1600]'),(0,48,720,1552))

    def test_camera_header_hint_must_not_overlap_project_progress(self):
        old='<hierarchy><node text="3 / 100 · 0.3초" bounds="[162,162][558,232]"/><node text="프로젝트 4번째 사진" bounds="[282,190][437,224]"/></hierarchy>'
        with self.assertRaisesRegex(RuntimeError, "Camera hint overlaps project progress"):qa.camera_header_evidence(old)
        self.assertTrue(qa.camera_header_evidence(old.replace('[282,190][437,224]','[282,240][437,274]'))['disjoint'])

    def test_tablet_swipe_starts_outside_enabled_quality_button(self):
        device = qa.Device()
        device.dump = Mock(return_value=(
            f'<hierarchy><node scrollable="true" package="{qa.PACKAGE}" bounds="[0,36][1200,1716]">'
            '<node clickable="true" enabled="true" content-desc="기본 화질, 720p" bounds="[122,1242][1079,1534]"/>'
            '</node></hierarchy>'))
        device.shell = Mock()
        with patch.object(qa.time, 'sleep'):
            self.assertTrue(device.scroll_down())
            self.assertTrue(device.scroll_down(reverse=True))
        x = device.shell.call_args_list[0].args[2]
        self.assertTrue(0 < x < 122 or 1079 <= x < 1200)
        self.assertEqual(device.shell.call_args_list[0].args, ('input', 'swipe', x, 1464, x, 456, 350))
        self.assertEqual(device.shell.call_args_list[1].args, ('input', 'swipe', 600, 456, 600, 1464, 350))

    def test_no_scrollable_content_never_swipes_a_dismissing_modal_backdrop(self):
        device=qa.Device();device.dump=Mock(return_value='<hierarchy><node clickable="true" bounds="[0,0][720,1600]"/></hierarchy>');device.shell=Mock()
        self.assertFalse(device.scroll_down())
        device.shell.assert_not_called()

    def test_submission_records_actual_ime_before_after_without_back_or_drag_and_requires_persistence(self):
        import json
        device=Mock()
        device.storage.return_value={'body-frame.projects.v1':json.dumps([{'id':'created','name':'QA_keyboard_large_font'}])}
        before={'visible':True,'source':'window-insets'};after={'visible':False,'source':'window-insets'}
        with patch.object(qa,'record_ime_visibility',side_effect=[before,after]) as observe:
            evidence=qa.creation_submit(device)
        self.assertTrue(evidence['projectPersisted']);self.assertFalse(evidence['keyboardDismissedForSubmit'])
        self.assertTrue(evidence['keyboardVisibleBeforeActivation'])
        self.assertEqual(evidence['imeVisibilityEvidence'],{'before':before,'after':after})
        self.assertEqual([call.args for call in observe.call_args_list],[(device,'submit-keyboard-before'),(device,'submit-keyboard-after')])
        device.activate.assert_called_once_with('프로젝트 만들기',prequery=False);device.shell.assert_not_called()
        device.ready.assert_called_once_with(['QA_keyboard_large_font 프로젝트 열기'])

    def test_background_tap_occurs_only_after_monitor_acknowledges_marker(self):
        device=Mock();events=[]
        def acknowledge(*args,**kwargs):
            device.shell.assert_not_called();events.append('marker-observed');return {'markerObserved':True}
        device.shell.side_effect=lambda *args,**kwargs:events.append('tap')
        with patch.object(qa,'await_log_marker',side_effect=acknowledge):
            _,ack=qa.begin_monitored_export(device,Mock(),bytearray(),'unique-marker',10,20)
        self.assertEqual(events,['marker-observed','tap']);self.assertTrue(ack['markerObserved'])
        device.shell.assert_called_once_with('input','tap',10,20)

    def test_missing_marker_never_injects_export_tap(self):
        device=Mock()
        with patch.object(qa,'await_log_marker',side_effect=RuntimeError('marker acknowledgement timed out')):
            with self.assertRaises(RuntimeError):qa.begin_monitored_export(device,Mock(),bytearray(),'unique-marker',10,20)
        device.shell.assert_not_called()


class CaptureScenarioTest(unittest.TestCase):
    def test_camera_waits_for_seeded_project_before_checking_header(self):
        # On API 28 both controls can be visible while the project is still loading.
        controls = '<node content-desc="프로젝트 선택"/><node content-desc="사진 촬영"/>'
        loading = f'<hierarchy>{controls}<node text="촬영할 프로젝트를 확인하고 있어요."/></hierarchy>'
        ready = (f'<hierarchy>{controls}<node text="3 / 100 · 0.3초" bounds="[158,118][562,146]"/>'
                 '<node text="프로젝트 4번째 사진" bounds="[260,1062][460,1098]"/></hierarchy>')
        device = qa.Device()
        device.dump = Mock(side_effect=[loading, ready])
        device.shell = Mock(return_value=f'mResumedActivity: {qa.PACKAGE}/.MainActivity')
        device.run = Mock(return_value=b'\x89PNG\r\n\x1a\n' + b'\0' * 8 + struct.pack('>II', 720, 1600))
        with tempfile.TemporaryDirectory() as tmp, patch.object(qa.time, 'sleep'):
            result = qa.capture(device, Path(tmp), 'camera', 'camera',
                                ['프로젝트 선택', '사진 촬영'], open_route=False)
            self.assertEqual(result['status'], 'captured', result.get('error'))
            self.assertEqual((Path(tmp) / 'camera.xml').read_text(), ready)
            self.assertEqual(result['cameraHeaderEvidence']['hintBounds'], [260, 1062, 460, 1098])

    def test_ambiguous_adb_failure_checks_selected_emulator_state(self):
        device = qa.Device('emulator-5554')
        failed_command = subprocess.CompletedProcess([], 1, b'', b'')
        for state, error_type in [(b'offline\n', qa.AdbTransportError), (b'device\n', RuntimeError)]:
            with self.subTest(state=state), patch.object(qa.subprocess, 'run', side_effect=[
                failed_command, subprocess.CompletedProcess([], 0, state, b'')
            ]) as run:
                with self.assertRaises(error_type) as error:
                    device.open('photo/qa-demo-photo-1', restart=False)
                self.assertIs(type(error.exception), error_type)
                run.assert_called_with(['adb', '-s', 'emulator-5554', 'get-state'], capture_output=True, timeout=4)

    def test_adb_timeout_is_retryable_only_if_transport_loss_is_confirmed(self):
        command_timeout = subprocess.TimeoutExpired('adb', 45)
        for state, error_type in [(b'offline\n', qa.AdbTransportError), (b'device\n', subprocess.TimeoutExpired)]:
            with self.subTest(state=state), patch.object(qa.subprocess, 'run', side_effect=[
                command_timeout, subprocess.CompletedProcess([], 0, state, b'')
            ]):
                with self.assertRaises(error_type):
                    qa.Device().open('photo/qa-demo-photo-1', restart=False)

    def test_disconnected_capture_preserves_screen_error_and_stops(self):
        device = Mock()
        device.open.side_effect = qa.AdbTransportError('device offline')
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary)
            with self.assertRaisesRegex(qa.AdbTransportError, 'device offline'):
                qa.capture(device, output, 'photo', 'photo/qa-demo-photo-1', ['기록 상세'])
            record = json.loads((output / 'photo.json').read_text())
        self.assertEqual(record['failureKind'], 'adb-transport')
        self.assertEqual(record['error'], 'device offline')
        device.run.assert_not_called()
        device.dump.assert_not_called()

    def test_capture_keeps_primary_failure_when_logcat_times_out(self):
        device = Mock()
        device.shell.return_value = '1'
        device.run.side_effect = [None, subprocess.TimeoutExpired('adb logcat', 8)]
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary)
            apk = output / 'app.apk'
            apk.write_bytes(b'APK')
            argv = ['capture-android-qa.py', '--apk', str(apk), '--output', str(output), '--scenario', 'keyboard']
            with patch('sys.argv', argv), patch.object(qa, 'Device', return_value=device), patch.object(
                qa, 'prepare_native_hierarchy', side_effect=RuntimeError('primary capture failure')
            ):
                with self.assertRaisesRegex(RuntimeError, 'primary capture failure'):
                    qa.main()
            manifest = json.loads((output / 'capture-manifest.json').read_text())
        self.assertEqual(manifest['fatalError'], 'primary capture failure')
        self.assertIn('logcat', manifest['diagnosticErrors'])
        self.assertNotIn('fatalKind', manifest)
        device.shell.assert_any_call('wm', 'size', 'reset', timeout=5)

    def test_capture_main_stops_after_disconnect_and_marks_retryable_failure(self):
        device = Mock()
        device.shell.return_value = '1'
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary)
            apk = output / 'app.apk'
            apk.write_bytes(b'APK')
            argv = ['capture-android-qa.py', '--apk', str(apk), '--output', str(output), '--scenario', 'keyboard']
            with patch('sys.argv', argv), patch.object(qa, 'Device', return_value=device), patch.object(
                qa, 'prepare_native_hierarchy', side_effect=qa.AdbTransportError('device offline')
            ):
                with self.assertRaisesRegex(qa.AdbTransportError, 'device offline'):
                    qa.main()
            manifest = json.loads((output / 'capture-manifest.json').read_text())
        self.assertEqual(manifest['fatalKind'], 'adb-transport')
        self.assertEqual(manifest['fatalError'], 'device offline')
        self.assertEqual(manifest['failed'], 0)
        device.shell.assert_called_once_with('getprop', 'ro.kernel.qemu', timeout=10)
        device.run.assert_called_once_with('install', '-r', '-g', apk)

    def run_scenario(self, scenario=None, profile=None, fail_screen=None):
        import json
        device=Mock()
        device.shell.side_effect=lambda *args,**kwargs:'1' if args==('getprop','ro.kernel.qemu') else ''
        device.dump.return_value='<hierarchy />'
        device.run.return_value=''
        calls=[]
        def capture(_device,directory,name,route,expected,action=None,open_route=True):
            calls.append((directory.name,name,action,open_route))
            if name == fail_screen:
                return dict(profile=directory.name, screen=name, status='failed', error='synthetic native failure')
            return dict(profile=directory.name,screen=name,status='captured')
        def video_failures(_device, directory):
            return [dict(profile=directory.name, screen=name, status='captured') for name in (
                'video-missing-original-result', 'video-missing-original',
                'video-corrupt-original-result', 'video-corrupt-original',
                'video-background-cancel-result', 'video-background-cancel')]
        def video_success(_device, directory, restart=True):
            return [dict(profile=directory.name, screen=name, status='captured') for name in (
                'video-export-completion', 'video-library-populated', 'video-detail', 'video-native-export')]
        def settled(_device, size, density):
            pixels = [int(value) for value in size.split('x')]
            return dict(requestedPixels=pixels, observedPixels=pixels, density=density)
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);apk=root/'reviewed.apk';apk.write_bytes(b'APK test')
            trust=root/'trust.json';trust.write_text(json.dumps({'clientMatch':True,'apkSha256':'exact-reviewed-hash'}))
            argv=['capture-android-qa.py','--apk',str(apk),'--output',str(root/'captures'),'--trust-manifest',str(trust)]
            if scenario is not None:argv+=['--scenario',scenario]
            if profile is not None:argv+=['--profile',profile]
            with patch.dict(qa.os.environ, {'GITHUB_ACTIONS': 'false'}),patch('sys.argv',argv),patch.object(qa,'Device',return_value=device),patch.object(qa,'capture',side_effect=capture),patch.object(qa,'prepare_native_hierarchy',return_value={'backend':'native-no-idle'}) as hierarchy,patch.object(qa,'fixture_jpeg',return_value=b'JPEG') as fixtures,patch.object(qa,'wait_for_visual_profile',side_effect=settled) as settle,patch.object(qa.time,'sleep'),patch.object(qa,'video_failure_and_background_smoke',side_effect=video_failures) as failures,patch.object(qa,'video_smoke',side_effect=video_success) as videos:
                if fail_screen is not None:
                    with self.assertRaisesRegex(SystemExit, '1 requested native captures failed'):
                        qa.main()
                else:
                    qa.main()
                expected_profiles = [item for item in qa.PROFILES if profile is None or item[0] == profile]
                self.assertEqual(settle.call_args_list, [call(device, size, density) for _, size, density in expected_profiles])
                manifest=json.loads((root/'captures/capture-manifest.json').read_text())
                files=sorted(str(path.relative_to(root/'captures')) for path in (root/'captures').rglob('*') if path.is_file())
            return manifest,calls,device,fixtures.call_count,failures.call_count,videos.call_count,files

    def test_keyboard_scenario_captures_only_both_large_font_creation_actions(self):
        manifest,calls,device,fixtures,failures,videos,files=self.run_scenario('keyboard')
        expected=[(profile,name,action,open_route) for profile,_,_ in qa.PROFILES for name,action,open_route in [
            ('create-project-large-font-keyboard',qa.creation_keyboard,True),
            ('create-project-large-font-submitted',qa.creation_submit,False)]]
        self.assertEqual(calls,expected)
        self.assertEqual(manifest['hierarchyBackend']['backend'],'native-no-idle')
        self.assertEqual(manifest['scenario'],'keyboard');self.assertEqual(manifest['captured'],4);self.assertEqual(manifest['failed'],0)
        self.assertEqual(manifest['apkTrust'],{'clientMatch':True,'apkSha256':'exact-reviewed-hash'})
        self.assertEqual([call.args for call in device.seed.call_args_list],[(False,'large'),(False,'large')])
        self.assertEqual((fixtures,failures,videos),(0,0,0),'keyboard-only capture must not generate media fixtures or run video acceptance/quota work')
        device.storage.assert_not_called()
        self.assertEqual(sum(call.args==('settings','put','system','font_scale','1.3') for call in device.shell.call_args_list),2)
        self.assertIn('mobile/device.txt',files);self.assertIn('tablet/device.txt',files)
        device.run.assert_any_call('install','-r','-g',unittest.mock.ANY)
        device.shell.assert_any_call('svc','wifi','disable',timeout=30);device.shell.assert_any_call('svc','data','disable')

    def test_default_all_matches_explicit_all_existing_capture_flow(self):
        default=self.run_scenario();explicit=self.run_scenario('all')
        self.assertEqual(default[1],explicit[1]);self.assertEqual(default[3:6],(6,2,2))
        self.assertEqual([call.args for call in default[2].seed.call_args_list],[call.args for call in explicit[2].seed.call_args_list])
        self.assertEqual(default[1][0][1],'create-project')
        self.assertIn(('mobile','camera',None,True),default[1]);self.assertIn(('tablet','video-create',None,True),default[1])
        self.assertIn('disable requested', default[0]['network'])
        self.assertIn('separate preflight evidence', default[0]['network'])
        self.assertIn('continuous isolation not verified', default[0]['network'])
        self.assertNotIn('mobile data disabled', default[0]['network'])

    def test_all_single_profile_keeps_the_same_capture_flow_and_manifest(self):
        full = self.run_scenario('all')
        self.assertNotIn('selectedProfile', full[0])
        self.assertEqual((full[0]['captured'], full[0]['failed']), (84, 0))
        for profile, excluded in [('mobile', 'tablet'), ('tablet', 'mobile')]:
            with self.subTest(profile=profile):
                partial = self.run_scenario('all', profile)
                manifest, calls, device, fixtures, failures, videos, files = partial
                self.assertEqual(calls, [entry for entry in full[1] if entry[0] == profile])
                self.assertEqual(manifest['captures'], [row for row in full[0]['captures'] if row['profile'] == profile])
                self.assertEqual(manifest['selectedProfile'], profile)
                self.assertEqual(manifest['apkSha256'], qa.hashlib.sha256(b'APK test').hexdigest())
                self.assertEqual((manifest['captured'], manifest['failed']), (42, 0))
                self.assertEqual((fixtures, failures, videos), (6, 1, 1))
                self.assertIn(f'{profile}/device.txt', files)
                self.assertNotIn(f'{excluded}/device.txt', files)
                self.assertEqual(sum(entry[1] == 'create-project-large-font-submitted' for entry in calls), 1)
                self.assertEqual(sum(entry[1] == 'camera' for entry in calls), 1)
        self.assertEqual(self.run_scenario(profile='mobile')[1], self.run_scenario('all', 'mobile')[1])

    def test_all_single_profile_keeps_failed_screen_in_manifest(self):
        manifest, calls, _, _, _, _, _ = self.run_scenario('all', 'mobile', fail_screen='camera')
        self.assertEqual(manifest['selectedProfile'], 'mobile')
        self.assertEqual((manifest['captured'], manifest['failed']), (41, 1))
        failed = [row for row in manifest['captures'] if row['status'] == 'failed']
        self.assertEqual(failed, [dict(profile='mobile', screen='camera', status='failed', error='synthetic native failure')])

    def test_native_geometry_mismatch_fails_before_any_profile_capture(self):
        screenshot = b'\x89PNG\r\n\x1a\n' + bytes(8) + struct.pack('>II', 1080, 1920)
        for scenario, profile in [('all', None), ('all', 'mobile'), ('keyboard', None)]:
            with self.subTest(scenario=scenario, profile=profile), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                apk = root / 'reviewed.apk'
                apk.write_bytes(b'APK test')
                device = Mock()
                device.shell.side_effect = lambda *args, **kwargs: '1' if args == ('getprop', 'ro.kernel.qemu') else ''
                device.run.side_effect = lambda *args, **kwargs: screenshot if args[:3] == ('exec-out', 'screencap', '-p') else ''
                argv = ['capture-android-qa.py', '--apk', str(apk), '--output', str(root / 'captures'),
                        '--scenario', scenario]
                if profile is not None:
                    argv += ['--profile', profile]
                with patch.dict(qa.os.environ, {'GITHUB_ACTIONS': 'false'}), patch('sys.argv', argv), \
                        patch.object(qa, 'Device', return_value=device), \
                        patch.object(qa, 'fixture_jpeg', return_value=b'JPEG'), \
                        patch.object(qa, 'prepare_native_hierarchy', return_value={}), \
                        patch.object(qa, 'recover_launcher_anr', return_value={}), \
                        patch.object(qa, 'capture') as capture, \
                        patch.object(qa.time, 'monotonic', side_effect=[0, 26]), patch.object(qa.time, 'sleep'):
                    with self.assertRaisesRegex(RuntimeError, 'Display viewport did not settle'):
                        qa.main()
                manifest = json.loads((root / 'captures' / 'capture-manifest.json').read_text())
                self.assertIn('captured=(1080, 1920)', manifest['fatalError'])
                self.assertEqual((manifest['captured'], manifest['failed'], manifest['captures']), (0, 0, []))
                capture.assert_not_called()
                device.seed.assert_not_called()
                device.shell.assert_any_call('wm', 'size', '720x1600')
                device.shell.assert_any_call('wm', 'density', 320)
                device.run.assert_any_call('exec-out', 'screencap', '-p', binary=True)

    def test_second_native_profile_mismatch_retains_first_as_partial_failure(self):
        images = iter([b'\x89PNG\r\n\x1a\n' + bytes(8) + struct.pack('>II', 720, 1600),
                       b'\x89PNG\r\n\x1a\n' + bytes(8) + struct.pack('>II', 1080, 1920)])
        device = Mock()
        device.shell.side_effect = lambda *args, **kwargs: '1' if args == ('getprop', 'ro.kernel.qemu') else ''
        device.run.side_effect = lambda *args, **kwargs: next(images) if args[:3] == ('exec-out', 'screencap', '-p') else ''
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            apk = root / 'reviewed.apk'
            apk.write_bytes(b'APK test')
            argv = ['capture-android-qa.py', '--apk', str(apk), '--output', str(root / 'captures'),
                    '--scenario', 'keyboard']
            def capture(_device, directory, name, *args, **kwargs):
                return dict(profile=directory.name, screen=name, status='captured')
            with patch.dict(qa.os.environ, {'GITHUB_ACTIONS': 'false'}), patch('sys.argv', argv), \
                    patch.object(qa, 'Device', return_value=device), patch.object(qa, 'capture', side_effect=capture), \
                    patch.object(qa, 'prepare_native_hierarchy', return_value={}), \
                    patch.object(qa, 'recover_launcher_anr', return_value={}), \
                    patch.object(qa.time, 'monotonic', side_effect=[0, 1, 27]), patch.object(qa.time, 'sleep'):
                with self.assertRaisesRegex(RuntimeError, 'Display viewport did not settle'):
                    qa.main()
            manifest = json.loads((root / 'captures' / 'capture-manifest.json').read_text())
            self.assertEqual(manifest['captured'], 2)
            self.assertTrue(all(item['profile'] == 'mobile' for item in manifest['captures']))
            self.assertIn('requested=(1200, 1920)', manifest['fatalError'])
            self.assertEqual([item.args for item in device.seed.call_args_list], [(False, 'large')])
            self.assertFalse((root / 'captures' / 'tablet').exists())

    def test_single_profile_keeps_fatal_error_and_apk_hash(self):
        device = Mock()
        device.shell.return_value = '1'
        device.run.return_value = ''
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            apk = root / 'reviewed.apk'
            apk.write_bytes(b'APK test')
            argv = ['capture-android-qa.py', '--apk', str(apk), '--output', str(root / 'captures'),
                    '--scenario', 'all', '--profile', 'mobile']
            with patch('sys.argv', argv), patch.object(qa, 'Device', return_value=device), \
                    patch.object(qa, 'fixture_jpeg', return_value=b'JPEG'), \
                    patch.object(qa, 'prepare_native_hierarchy', side_effect=RuntimeError('fixture setup failed')):
                with self.assertRaisesRegex(RuntimeError, 'fixture setup failed'):
                    qa.main()
            manifest = json.loads((root / 'captures' / 'capture-manifest.json').read_text())
        self.assertEqual(manifest['selectedProfile'], 'mobile')
        self.assertEqual(manifest['apkSha256'], qa.hashlib.sha256(b'APK test').hexdigest())
        self.assertEqual(manifest['fatalError'], 'fixture setup failed')
        self.assertEqual((manifest['captured'], manifest['failed'], manifest['captures']), (0, 0, []))

    def run_visual_scenario(self, profile=None, fail_screen=False):
        device = Mock()
        device.shell.side_effect = lambda *args, **kwargs: '1' if args == ('getprop', 'ro.kernel.qemu') else ''
        device.run.return_value = ''
        device.dump.return_value = '<hierarchy />'
        calls = []

        def capture(_device, directory, name, route, expected, action=None, open_route=True):
            current_profile, variant = directory.parent.name, directory.name
            calls.append((current_profile, variant, name, route, tuple(expected), action, open_route))
            if fail_screen and (current_profile, variant, name) == ('phone-412dp', 'light-130', 'camera'):
                return dict(profile=variant, screen=name, status='failed', error='synthetic screen failure')
            return dict(profile=variant, screen=name, status='captured')

        def settled(_device, size, density):
            pixels = [int(value) for value in size.split('x')]
            return {'requestedPixels': pixels, 'observedPixels': pixels, 'density': density}

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            apk = root / 'reviewed.apk'
            apk.write_bytes(b'visual APK')
            argv = ['capture-android-qa.py', '--apk', str(apk), '--output', str(root / 'captures'), '--scenario', 'visual']
            if profile is not None:
                argv += ['--profile', profile]
            with patch.dict(qa.os.environ, {'GITHUB_ACTIONS': 'false'}), patch('sys.argv', argv), \
                    patch.object(qa, 'Device', return_value=device), patch.object(qa, 'capture', side_effect=capture), \
                    patch.object(qa, 'wait_for_visual_profile', side_effect=settled), \
                    patch.object(qa, 'prepare_native_hierarchy', return_value={'backend': 'native-no-idle'}), \
                    patch.object(qa.time, 'sleep'):
                if fail_screen:
                    with self.assertRaisesRegex(SystemExit, '1 requested native captures failed'):
                        qa.main()
                else:
                    qa.main()
                manifest = json.loads((root / 'captures' / 'capture-manifest.json').read_text())
                files = sorted(str(path.relative_to(root / 'captures')) for path in (root / 'captures').rglob('*') if path.is_file())
        return manifest, calls, device, files

    def test_visual_single_profile_keeps_all_variants_and_screens(self):
        full, full_calls, _, _ = self.run_visual_scenario()
        self.assertEqual((full['captured'], full['failed']), (200, 0))
        self.assertNotIn('selectedProfile', full)
        self.assertEqual(len(full['visualDesignMatrix']['profiles']), 4)
        for profile in ('phone-360dp', 'phone-412dp', 'tablet-600dp', 'tablet-750dp'):
            with self.subTest(profile=profile):
                manifest, calls, device, files = self.run_visual_scenario(profile)
                matrix = manifest['visualDesignMatrix']
                self.assertEqual(manifest['selectedProfile'], profile)
                self.assertEqual(manifest['apkSha256'], qa.hashlib.sha256(b'visual APK').hexdigest())
                self.assertEqual((manifest['captured'], manifest['failed']), (50, 0))
                self.assertEqual(calls, [entry for entry in full_calls if entry[0] == profile])
                self.assertEqual(manifest['captures'], [row for row in full['captures'] if row['profile'] == profile])
                self.assertEqual([row['name'] for row in matrix['profiles']], [profile])
                self.assertEqual(set(matrix['displaySettleEvidence']), {profile})
                self.assertEqual(matrix['variants'], full['visualDesignMatrix']['variants'])
                self.assertEqual(matrix['screens'], full['visualDesignMatrix']['screens'])
                self.assertIn(f'{profile}/device.txt', files)
                self.assertFalse(any(path.endswith('/device.txt') and path != f'{profile}/device.txt' for path in files))

    def test_visual_single_profile_keeps_failed_screen_in_manifest(self):
        manifest, calls, _, _ = self.run_visual_scenario('phone-412dp', fail_screen=True)
        self.assertEqual(manifest['selectedProfile'], 'phone-412dp')
        self.assertEqual((manifest['captured'], manifest['failed'], len(calls)), (49, 1, 50))
        failed = [row for row in manifest['captures'] if row['status'] == 'failed']
        self.assertEqual(len(failed), 1)
        self.assertEqual((failed[0]['profile'], failed[0]['variant'], failed[0]['screen'], failed[0]['error']),
                         ('phone-412dp', 'light-130', 'camera', 'synthetic screen failure'))

    def test_invalid_profile_or_scenario_combination_fails_before_side_effects(self):
        import contextlib
        import io
        combinations = [('all', 'phone-360dp'), ('visual', 'mobile'), ('keyboard', 'mobile'),
                        ('project-capture', 'mobile'), ('all', 'unknown')]
        for scenario, profile in combinations:
            with self.subTest(scenario=scenario, profile=profile), tempfile.TemporaryDirectory() as temporary:
                output = Path(temporary) / 'must-not-exist'
                argv = ['capture-android-qa.py', '--apk', 'missing.apk', '--output', str(output),
                        '--scenario', scenario, '--profile', profile]
                with contextlib.redirect_stderr(io.StringIO()), patch('sys.argv', argv), \
                        patch.object(qa, 'Device') as device, patch.object(qa, 'fixture_jpeg') as fixtures:
                    with self.assertRaises(SystemExit):
                        qa.main()
                device.assert_not_called()
                fixtures.assert_not_called()
                self.assertFalse(output.exists())

    def test_unknown_scenario_is_rejected_before_device_or_fixture_access(self):
        import contextlib
        import io
        with contextlib.redirect_stderr(io.StringIO()),patch('sys.argv',['capture-android-qa.py','--apk','missing.apk','--output','unused','--scenario','keyboard;invalid']),patch.object(qa,'Device') as device,patch.object(qa,'fixture_jpeg') as fixtures:
            with self.assertRaises(SystemExit):qa.main()
        device.assert_not_called();fixtures.assert_not_called()

    def test_workflow_selection_validates_scenario_before_authenticated_build_calls(self):
        import json
        import subprocess
        import textwrap
        workflow=(Path(__file__).parents[1]/'.github/workflows/body-frame-device-recapture.yml').read_text()
        script=textwrap.dedent(workflow.split('          script: |\n',1)[1].split('      - uses: actions/download-artifact',1)[0])
        harness="""
const {script,selection,env={}}=JSON.parse(process.argv[1]);
const outputs={};let authenticatedCalls=0;
const run=new(require('node:vm').Script)(`(async function(require,process,core,github,context){${script} })`).runInThisContext();
const files={existsSync:()=>true,readFileSync:()=>JSON.stringify(selection),mkdirSync:()=>{},writeFileSync:()=>{}};
const actions={getWorkflowRun:async()=>{authenticatedCalls++;return {data:{repository:{full_name:'owner/repo'},html_url:'https://example.invalid/run',head_sha:'a'.repeat(40)}};},listJobsForWorkflowRun:async()=>({data:{jobs:[{name:'build-apk',conclusion:'success',id:1}]}}),downloadJobLogsForWorkflowRun:async()=>({data:'git log -1 --format=%H\\n'+ 'b'.repeat(40)})};
run(()=>files,{env},{setOutput:(key,value)=>outputs[key]=value},{rest:{actions}},{repo:{owner:'owner',repo:'repo'}}).then(()=>console.log(JSON.stringify({outputs,authenticatedCalls}))).catch(error=>console.log(JSON.stringify({error:error.message,authenticatedCalls})));
"""
        base={'apk_run_id':123,'apk_sha256':'a'*64}
        for value,expected in [(None,'all'),('all','all'),('keyboard','keyboard'),('project-capture','project-capture'),('video','video'),('keyboard; echo unsafe',None),('',None),([],None)]:
            selection=dict(base)
            if value is not None:selection['capture_scenario']=value
            result=subprocess.run(['node','-e',harness,json.dumps(dict(script=script,selection=selection))],capture_output=True,text=True,check=True)
            data=json.loads(result.stdout)
            if expected is None:self.assertIn('capture scenario',data['error']);self.assertEqual(data['authenticatedCalls'],0)
            else:self.assertEqual(data['outputs']['capture_scenario'],expected);self.assertEqual(data['authenticatedCalls'],1)
        for scenario in ['all','keyboard','project-capture','video','keyboard; echo unsafe']:
            env={'APK_RUN_ID':'123','APK_SHA256':'a'*64,'CAPTURE_SCENARIO':scenario}
            result=subprocess.run(['node','-e',harness,json.dumps(dict(script=script,selection={},env=env))],capture_output=True,text=True,check=True)
            data=json.loads(result.stdout)
            if scenario in ['all','keyboard','project-capture','video']:self.assertEqual(data['outputs']['capture_scenario'],scenario)
            else:self.assertEqual(data['authenticatedCalls'],0);self.assertIn('capture scenario',data['error'])
        for api_level in ['26', '27', '28', '29', '30', '31', '32', '33', '34', '35', '36', '37', '25', '38', '35;echo unsafe', '']:
            env={'APK_RUN_ID':'123','APK_SHA256':'a'*64,'CAPTURE_SCENARIO':'project-capture','CAPTURE_API_LEVEL':api_level}
            result=subprocess.run(['node','-e',harness,json.dumps(dict(script=script,selection={},env=env))],capture_output=True,text=True,check=True)
            data=json.loads(result.stdout)
            if api_level in [str(value) for value in range(26, 38)]:
                self.assertEqual(data['outputs']['api_level'], api_level)
                package_level = '37.0' if api_level == '37' else api_level
                self.assertEqual(data['outputs']['platform_api_level'], package_level)
                self.assertEqual(data['outputs']['system_image_api_level'], package_level)
            else:
                self.assertEqual(data['authenticatedCalls'], 0)
                self.assertIn('Invalid Android API level', data['error'])
        for scenario, profile, accepted in [('all', 'all', True), ('all', 'mobile', True), ('all', 'tablet', True),
                                             ('visual', 'tablet-750dp', True), ('visual', 'all', False),
                                             ('visual', 'phone-412dp', True), ('stage13', 'phone-360dp', True),
                                             ('stage13', 'phone-412dp', True), ('stage13', 'tablet-600dp', True),
                                             ('stage13', 'tablet-750dp', True), ('stage13', 'all', False),
                                             ('stage13', 'mobile', False), ('stage13', '../tablet-750dp', False),
                                             ('all', 'phone-360dp', False), ('video', 'phone-412dp', False),
                                             ('visual', 'mobile', False), ('all', 'tablet-750dp', False),
                                             ('keyboard', 'all', True), ('project-capture', 'all', True), ('video', 'all', True),
                                             ('keyboard', 'mobile', False), ('project-capture', 'tablet', False),
                                             ('video', 'mobile', False), ('video', 'tablet', False),
                                             ('all', 'mobile;echo unsafe', False), ('all', '../mobile', False)]:
            env={'APK_RUN_ID':'123','APK_SHA256':'a'*64,'CAPTURE_SCENARIO':scenario,
                 'CAPTURE_API_LEVEL':'26','CAPTURE_PROFILE':profile}
            result=subprocess.run(['node','-e',harness,json.dumps(dict(script=script,selection={},env=env))],capture_output=True,text=True,check=True)
            data=json.loads(result.stdout)
            if accepted:
                self.assertEqual(data['outputs']['capture_profile'], profile)
                self.assertEqual(data['authenticatedCalls'], 1)
            else:
                self.assertEqual(data['authenticatedCalls'], 0)
                self.assertIn('single profile', data['error'])
        self.assertIn('--scenario "$CAPTURE_SCENARIO"',workflow)
        self.assertIn('CAPTURE_SCENARIO: ${{ steps.selected.outputs.capture_scenario }}',workflow)
        self.assertIn('api-level: ${{ steps.selected.outputs.platform_api_level }}',workflow)
        self.assertIn('system-image-api-level: ${{ steps.selected.outputs.system_image_api_level }}',workflow)
        self.assertIn('getprop ro.build.version.sdk',workflow)
        self.assertIn('device-api-observed.txt',workflow)
        self.assertIn('emulator-outcome.txt',workflow)
        self.assertIn('EXPECTED_ANDROID_SDK: ${{ steps.selected.outputs.api_level }}',workflow)
        self.assertIn('EXPECTED_MAIN_SHA: ${{ github.sha }}',workflow)
        self.assertIn('EXPECTED_APK_SHA256: ${{ steps.selected.outputs.apk_sha256 }}',workflow)
        self.assertIn('scripts/capture-stage13-android.py --preflight',workflow)
        self.assertIn('--output artifacts/native-qa/preflight && python3 scripts/capture-android-qa.py',workflow)
        self.assertIn('--output artifacts/native-qa/preflight && python3 scripts/capture-stage13-android.py --profile "$CAPTURE_PROFILE"',workflow)
        self.assertIn('--output artifacts/native-qa/preflight && python3 scripts/run_ui_r05_native_video.py',workflow)
        self.assertIn("github.event.pull_request.number || format('{0}-{1}-{2}-{3}', github.ref, inputs.api_level || '35', inputs.capture_scenario || 'all', inputs.capture_profile || 'all')", workflow)
        self.assertIn('cancel-in-progress: true', workflow)


class ProjectCaptureScenarioTest(unittest.TestCase):
    app_dir = '/data/user/0/' + qa.PACKAGE
    hosted_env = {
        'GITHUB_ACTIONS': 'true', 'RUNNER_ENVIRONMENT': 'github-hosted',
        'GITHUB_REPOSITORY': 'hebi10/travelframe', 'GITHUB_EVENT_NAME': 'workflow_dispatch',
        'GITHUB_WORKFLOW': 'Body Frame recapture verified existing APK',
    }

    def fixture(self):
        return qa.fixture_values(self.app_dir, multi_project=True)

    def trust(self, sha):
        return dict(clientMatch=True, apkSha256=sha, expectedApkSha256=sha,
                    selectedClientTreeFingerprint='a'*64, currentClientTreeFingerprint='a'*64,
                    selectedRun=dict(repository='hebi10/travelframe'))

    def new_photo(self, project_id, photo_id, sequence):
        return dict(id=photo_id, projectId=project_id, sequence=sequence, localFileStatus='available',
                    uri=f'file://{self.app_dir}/files/photos/{project_id}/photo-{photo_id}.jpg',
                    previewUri=f'file://{self.app_dir}/files/photo-previews/{project_id}/photo-{photo_id}.jpg')

    def storage_with_cover(self, storage, project_id, photo_id):
        projects = json.loads(storage['body-frame.projects.v1'])
        for project in projects:
            if project['id'] == project_id:
                project.update(coverPhotoId=photo_id, updatedAt='2026-12-16T09:00:00.000Z')
        return dict(storage, **{'body-frame.projects.v1': json.dumps(projects)})

    def storage_with_photos(self, storage, photos, last_active):
        return dict(storage, **{'travel-frame.photos.v1': json.dumps(list(photos.values())),
                                'body-frame.last-active-project-id.v1': last_active})

    def test_real_ffmpeg_decodes_valid_synthetic_jpeg_and_rejects_corrupt_body(self):
        with patch.dict(qa.os.environ, {'BODY_FRAME_STORE_DEMO_FIXTURES': '0'}):
            jpeg = qa.fixture_jpeg(1, preview=True)
        result = qa.inspect_project_jpeg(jpeg)
        self.assertEqual((result['width'], result['height'], result['decodedFrames']), (360, 480, 1))
        self.assertTrue(result['fullyDecoded'])
        fake = b'\xff\xd8' + b'x'*160 + b'\xff\xd9'
        with self.assertRaisesRegex(RuntimeError, 'JPEG'):
            qa.inspect_project_jpeg(fake)

    def test_network_readback_requires_disabled_radios_and_no_networks(self):
        outputs = {
            ('settings', 'get', 'global', 'wifi_on'): '0',
            ('settings', 'get', 'global', 'mobile_data'): '0',
            ('settings', 'list', 'global'): 'mobile_data1=0\n',
            ('dumpsys', 'wifi'): 'Wi-Fi is disabled\n',
            ('dumpsys', 'connectivity'): 'Active default network: none\nCurrent Networks:\nNetwork Requests:\n',
        }
        device = Mock()
        device.shell.side_effect = lambda *args, **kwargs: outputs[args]
        self.assertTrue(qa.inspect_project_capture_network(device)['verified'])
        changes = [
            (('settings', 'get', 'global', 'wifi_on'), '1'),
            (('settings', 'get', 'global', 'mobile_data'), ''),
            (('settings', 'get', 'global', 'mobile_data'), 'unexpected'),
            (('settings', 'list', 'global'), 'mobile_data=1\nmobile_data1=0\n'),
            (('settings', 'list', 'global'), 'mobile_data1=unexpected\n'),
            (('settings', 'list', 'global'), 'mobile_data1=0\nmobile_data1=1\n'),
            (('dumpsys', 'wifi'), 'Wi-Fi is enabled\n'),
            (('dumpsys', 'connectivity'), 'Active default network: 100\nCurrent Networks:\n  NetworkAgentInfo{100}\nNetwork Requests:\n'),
            (('dumpsys', 'connectivity'), 'unknown format'),
        ]
        for command, value in changes:
            previous = outputs[command]
            outputs[command] = value
            with self.subTest(command=command, value=value):
                self.assertFalse(qa.inspect_project_capture_network(device)['verified'])
            outputs[command] = previous
        outputs[('settings', 'get', 'global', 'mobile_data')] = 'null\n'
        unknown = qa.inspect_project_capture_network(device)
        self.assertEqual(unknown['mobileDataSettingRaw'], 'null\n')
        self.assertIsNone(unknown['mobileDataSettingOff'])
        self.assertEqual(unknown['mobileDataSettingStatus'], 'unknown')
        self.assertTrue(unknown['verified'])
        outputs[('settings', 'get', 'global', 'mobile_data')] = '1\n'
        outputs[('settings', 'list', 'global')] = 'mobile_data1=1\n'
        enabled = qa.inspect_project_capture_network(device)
        self.assertTrue(enabled['verified'])
        self.assertFalse(enabled['mobileDataSettingOff'])
        self.assertEqual(enabled['mobileDataSettingStatus'], 'on')
        self.assertEqual(enabled['subscriptionSettingsStatus'], 'observed-on')

    def test_current_networks_requires_a_complete_known_next_section(self):
        outputs = {
            ('settings', 'get', 'global', 'wifi_on'): '0\n',
            ('settings', 'get', 'global', 'mobile_data'): '0\n',
            ('settings', 'list', 'global'): 'mobile_data1=0\n',
            ('dumpsys', 'wifi'): 'Wi-Fi is disabled\n',
        }
        device = Mock()
        device.shell.side_effect = lambda *args, **kwargs: outputs[args]
        # Android 8 / API 26 and current AOSP formats, including CRLF output.
        for ending, expected in [('Network Requests:\n', 'Network Requests:'),
                                 ('Status for known UIDs:\n', 'Status for known UIDs:'),
                                 ('Status for known UIDs:\r\n', 'Status for known UIDs:')]:
            outputs[('dumpsys', 'connectivity')] = 'Active default network: none\nCurrent Networks:\n\n' + ending
            with self.subTest(ending=ending):
                evidence = qa.inspect_project_capture_network(device)
                self.assertTrue(evidence['verified'])
                self.assertTrue(evidence['currentNetworksParsed'])
                self.assertEqual(evidence['currentNetworksNextSection'], expected)
        for ending in ['', '\n', '   \n', 'Network Requests', 'Network Requests:',
                       'Status for known UIDs:', 'Unknown Section:\n', '  Network Requests:\n',
                       '  NetworkAgentInfo{ VPN }\n']:
            outputs[('dumpsys', 'connectivity')] = 'Active default network: none\nCurrent Networks:\n' + ending
            with self.subTest(truncated_or_unknown=ending):
                evidence = qa.inspect_project_capture_network(device)
                self.assertFalse(evidence['verified'])
                self.assertFalse(evidence['currentNetworksParsed'])
                self.assertIsNone(evidence['currentNetworksNextSection'])
        outputs[('dumpsys', 'connectivity')] = (
            'Active default network: none\nCurrent Networks:\n  NetworkAgentInfo{ VPN }\n'
            'Status for known UIDs:\n')
        self.assertFalse(qa.inspect_project_capture_network(device)['verified'])

    def test_android_10_background_policy_never_hides_current_networks_or_incomplete_dumps(self):
        outputs = {
            ('settings', 'get', 'global', 'wifi_on'): '0\n',
            ('settings', 'get', 'global', 'mobile_data'): '0\n',
            ('settings', 'list', 'global'): 'mobile_data1=0\n',
            ('dumpsys', 'wifi'): 'Wi-Fi is disabled\n',
        }
        device = Mock()
        device.shell.side_effect = lambda *args, **kwargs: outputs[args]

        def inspect(dump):
            outputs[('dumpsys', 'connectivity')] = dump
            return qa.inspect_project_capture_network(device)

        prefix = 'Active default network: none\n\nCurrent Networks:\n\n'
        policy = 'Restrict background: false\n\n'
        status = 'Status for known UIDs:\n'
        offline = prefix + policy + status + '  UID=10118 rules=1 (ALLOW_METERED|NONE)\n\nNetwork Requests:\n'
        for dump in (offline, offline.replace('false', 'true').replace('\n', '\r\n')):
            with self.subTest(offline=dump):
                proof = inspect(dump)
                self.assertTrue(proof['verified'])
                self.assertTrue(proof['noCurrentNetworks'])
                self.assertEqual(proof['currentNetworksNextSection'], 'Status for known UIDs:')

        network = '  NetworkAgentInfo{ VPN }\n'
        for body in (network + policy, policy + network, '  ' + policy, policy * 2,
                     'Restrict background: unknown\n', 'Other setting: false\n'):
            with self.subTest(body=body):
                proof = inspect(prefix + body + status)
                self.assertFalse(proof['verified'])
                self.assertFalse(proof['noCurrentNetworks'])

        for dump in (prefix + policy, prefix + policy + status.rstrip(),
                     prefix + policy + 'Network Requests:\n',
                     'Active default network: 100\n' + offline,
                     offline + 'Active default network:\n',
                     offline + 'Current Networks:\n' + network + status,
                     '  Current Networks:\n' + network + status + offline):
            with self.subTest(ambiguous_or_truncated=dump):
                self.assertFalse(inspect(dump)['verified'])

    def test_missing_subscription_keys_are_unknown_not_proof_they_are_off(self):
        outputs = {
            ('settings', 'get', 'global', 'wifi_on'): '0\n',
            ('settings', 'get', 'global', 'mobile_data'): '0\n',
            ('settings', 'list', 'global'): 'wifi_on=0\nmobile_data=0\n',
            ('dumpsys', 'wifi'): 'Wi-Fi is disabled\n',
            ('dumpsys', 'connectivity'): 'Active default network: none\nCurrent Networks:\nNetwork Requests:\n',
        }
        device = Mock()
        device.shell.side_effect = lambda *args, **kwargs: outputs[args]
        evidence = qa.inspect_project_capture_network(device)
        self.assertTrue(evidence['verified'])
        self.assertIsNone(evidence['subscriptionSettingsOff'])
        self.assertEqual(evidence['subscriptionSettingsStatus'], 'unknown')
        self.assertIn('absence does not verify all subscriptions', evidence['subscriptionSettingsScope'])
        outputs[('settings', 'list', 'global')] = 'mobile_data1=0\n'
        evidence = qa.inspect_project_capture_network(device)
        self.assertTrue(evidence['subscriptionSettingsOff'])
        self.assertEqual(evidence['subscriptionSettingsStatus'], 'observed-off')

    def test_multi_project_fixture_is_local_only_and_preserves_three_originals(self):
        values = self.fixture()
        projects = json.loads(values['body-frame.projects.v1'])
        photos = json.loads(values['travel-frame.photos.v1'])
        settings = json.loads(values['travel-frame.settings.v1'])
        self.assertEqual({p['id'] for p in projects}, {qa.PROJECT, qa.PROJECT_B})
        self.assertEqual([p['sequence'] for p in photos], [1, 2, 3])
        self.assertTrue(all(p['projectId'] == qa.PROJECT for p in photos))
        self.assertEqual(values['body-frame.last-active-project-id.v1'], qa.PROJECT)
        self.assertEqual(settings['cameraSaveScope'], 'app')
        self.assertEqual(settings['storageMode'], 'local_only')
        self.assertFalse(settings['cloudBackupEnabled'])
        self.assertFalse(json.loads(values['body-frame.measurement-settings.v1'])[qa.PROJECT_B]['enabled'])
        self.assertFalse(any('firebase' in key or 'owner' in key for key in values))
        with self.assertRaises(ValueError):
            qa.fixture_values(self.app_dir, populated=False, multi_project=True)

    def test_guard_rejects_untrusted_environment_and_physical_device_before_mutation(self):
        device = qa.Device()
        device.shell = Mock()
        with patch.dict(qa.os.environ, {}, clear=True):
            with self.assertRaisesRegex(RuntimeError, 'hosted disposable'):
                device.seed(True, multi_project=True)
        device.shell.assert_not_called()
        with patch.dict(qa.os.environ, self.hosted_env, clear=True):
            device.shell.return_value = '0'
            with self.assertRaisesRegex(RuntimeError, 'Android emulator'):
                qa.verify_project_capture_emulator(device, require_clean_install=True)
        device.shell.assert_called_once_with('getprop', 'ro.kernel.qemu', timeout=10)

    def test_guard_rejects_preexisting_app_or_unverified_installation(self):
        device = qa.Device()
        device.shell = Mock(side_effect=['1', f'package:{qa.PACKAGE}\n'])
        with patch.dict(qa.os.environ, self.hosted_env, clear=True):
            with self.assertRaisesRegex(RuntimeError, 'existing app installation'):
                qa.verify_project_capture_emulator(device, require_clean_install=True)
            self.assertFalse(getattr(device, 'project_capture_clean_install', False))
            device.shell = Mock(return_value='1')
            with self.assertRaisesRegex(RuntimeError, 'previously verified clean'):
                device.seed(True, multi_project=True)
        device.shell.assert_called_once_with('getprop', 'ro.kernel.qemu', timeout=10)

    def test_guard_allows_only_clean_hosted_emulator(self):
        device = qa.Device()
        device.shell = Mock(side_effect=['1', ''])
        with patch.dict(qa.os.environ, self.hosted_env, clear=True):
            qa.verify_project_capture_emulator(device, require_clean_install=True)
        self.assertTrue(device.project_capture_clean_install)
        self.assertEqual(device.shell.call_args_list, [
            call('getprop', 'ro.kernel.qemu', timeout=10),
            call('pm', 'list', 'packages', '-u', qa.PACKAGE, timeout=10)])

    def test_guard_never_uses_store_demo_media_as_synthetic_fixture(self):
        device = qa.Device()
        device.shell = Mock()
        with patch.dict(qa.os.environ, dict(self.hosted_env, BODY_FRAME_STORE_DEMO_FIXTURES='1'), clear=True):
            with self.assertRaisesRegex(RuntimeError, 'generated monochrome'):
                qa.verify_project_capture_emulator(device, require_clean_install=True)
        device.shell.assert_not_called()

    def test_selected_apk_and_client_fingerprint_must_be_verified(self):
        sha = '1'*64
        qa.validate_project_capture_trust(self.trust(sha), sha)
        changes = [dict(clientMatch=False), dict(apkSha256='2'*64),
                   dict(expectedApkSha256='2'*64), dict(currentClientTreeFingerprint='b'*64),
                   dict(selectedClientTreeFingerprint=''), dict(selectedRun=dict(repository='other/repo'))]
        for change in changes:
            with self.subTest(change=change), self.assertRaisesRegex(RuntimeError, 'verified exact APK'):
                qa.validate_project_capture_trust(dict(self.trust(sha), **change), sha)

    def test_photo_delta_rejects_wrong_project_sequence_missing_or_changed_original(self):
        before = qa.capture_photo_map(self.fixture())
        added = self.new_photo(qa.PROJECT_B, 'qa-new-b', 1)
        after = dict(before, **{'qa-new-b': added})
        self.assertEqual(qa.verify_capture_delta(before, after, qa.PROJECT_B, 1, self.app_dir), added)
        invalid = [
            (before, qa.PROJECT_B, 1),
            (after, qa.PROJECT, 1),
            (after, qa.PROJECT_B, 2),
            (dict(after, **{'extra': self.new_photo(qa.PROJECT, 'extra', 4)}), qa.PROJECT_B, 1),
            ({key: value for key, value in after.items() if key != 'qa-demo-photo-1'}, qa.PROJECT_B, 1),
            (dict(after, **{'qa-demo-photo-1': dict(before['qa-demo-photo-1'], sequence=7)}), qa.PROJECT_B, 1),
            (dict(after, **{'qa-demo-photo-1': dict(before['qa-demo-photo-1'], localFileStatus='cloud_only')}), qa.PROJECT_B, 1),
            (dict(after, **{'qa-demo-photo-1': dict(before['qa-demo-photo-1'], width=1)}), qa.PROJECT_B, 1),
            (dict(after, **{'qa-demo-photo-1': dict(before['qa-demo-photo-1'], height=1)}), qa.PROJECT_B, 1),
            (dict(after, **{'qa-new-b': dict(added, uri='file:///outside/user.jpg')}), qa.PROJECT_B, 1),
            (dict(after, **{'qa-new-b': dict(added, localFileStatus='cloud_only')}), qa.PROJECT_B, 1),
        ]
        for candidate, project, sequence in invalid:
            with self.subTest(project=project, sequence=sequence, candidate=candidate), self.assertRaises(RuntimeError):
                qa.verify_capture_delta(before, candidate, project, sequence, self.app_dir)

    def test_project_delta_requires_selected_cover_and_preserves_both_project_records(self):
        storage = self.fixture()
        before = qa.capture_project_map(storage)
        after = qa.capture_project_map(self.storage_with_cover(storage, qa.PROJECT_B, 'qa-new-b'))
        qa.verify_capture_project_delta(before, after, qa.PROJECT_B, 'qa-new-b')
        for broken in [
            dict(after, **{qa.PROJECT_B: dict(after[qa.PROJECT_B], coverPhotoId='wrong')}),
            dict(after, **{qa.PROJECT_B: dict(after[qa.PROJECT_B], name='altered')}),
            dict(after, **{qa.PROJECT: dict(after[qa.PROJECT], archived=True)}),
            dict(after, **{qa.PROJECT: dict(after[qa.PROJECT], coverPhotoId='altered')}),
        ]:
            with self.subTest(projects=broken), self.assertRaises(RuntimeError):
                qa.verify_capture_project_delta(before, broken, qa.PROJECT_B, 'qa-new-b')

    def test_capture_delta_waits_for_cover_without_needing_transient_message(self):
        storage = self.fixture()
        before = qa.capture_photo_map(storage)
        projects = qa.capture_project_map(storage)
        photo = self.new_photo(qa.PROJECT_B, 'qa-new-b', 1)
        after = dict(before, **{'qa-new-b': photo})
        pending = self.storage_with_photos(storage, after, qa.PROJECT_B)
        completed = self.storage_with_cover(pending, qa.PROJECT_B, photo['id'])
        device = Mock()
        device.storage.side_effect = [pending, completed]
        with patch.object(qa.time, 'monotonic', side_effect=[0, 1, 2]), patch.object(qa.time, 'sleep'):
            result, added, _ = qa.wait_for_capture_delta(device, before, projects, qa.PROJECT_B, 1, self.app_dir, seconds=10)
        self.assertEqual(result, after)
        self.assertEqual(added, photo)
        self.assertEqual(device.storage.call_count, 2)
        device = Mock()
        device.storage.return_value = pending
        with patch.object(qa.time, 'monotonic', side_effect=[0, 1, 2]), patch.object(qa.time, 'sleep'):
            with self.assertRaisesRegex(RuntimeError, 'cover does not match'):
                qa.wait_for_capture_delta(device, before, projects, qa.PROJECT_B, 1, self.app_dir, seconds=1.5)

    def test_second_snapshot_rejects_changed_photo_or_project_record(self):
        storage = self.fixture()
        photos = qa.capture_photo_map(storage)
        projects = qa.capture_project_map(storage)
        for key in ('photo', 'project'):
            changed = dict(storage)
            if key == 'photo':
                modified = dict(photos)
                modified['qa-demo-photo-1'] = dict(modified['qa-demo-photo-1'], width=1)
                changed['travel-frame.photos.v1'] = json.dumps(list(modified.values()))
            else:
                modified = dict(projects)
                modified[qa.PROJECT] = dict(modified[qa.PROJECT], coverPhotoId='wrong')
                changed['body-frame.projects.v1'] = json.dumps(list(modified.values()))
            device = Mock()
            device.storage.return_value = changed
            with self.subTest(key=key), tempfile.TemporaryDirectory() as temporary, patch.object(qa.time, 'sleep'):
                with self.assertRaisesRegex(RuntimeError, 'records changed'):
                    qa.verify_second_capture_snapshot(device, photos, projects, {}, Path(temporary), qa.PROJECT, self.app_dir)
            device.run.assert_not_called()

    def test_shutter_and_second_snapshot_propagate_disconnect_without_retry(self):
        xml = '<hierarchy><node content-desc="사진 촬영" clickable="true" enabled="true" bounds="[0,0][100,100]"/></hierarchy>'
        for wait in ('shutter', 'snapshot'):
            device = Mock()
            device.dump.return_value = xml
            device.viewport.side_effect = qa.AdbTransportError('offline')
            device.storage.side_effect = qa.AdbTransportError('offline')
            with self.subTest(wait=wait), tempfile.TemporaryDirectory() as temporary, patch.object(qa.time, 'sleep') as sleep:
                with self.assertRaisesRegex(qa.AdbTransportError, 'offline'):
                    if wait == 'shutter':
                        qa.wait_for_enabled_shutter(device)
                    else:
                        qa.verify_second_capture_snapshot(device, {}, {}, {}, Path(temporary), qa.PROJECT, self.app_dir)
            if wait == 'shutter':
                device.dump.assert_called_once()
                device.viewport.assert_called_once()
                sleep.assert_not_called()
            else:
                device.storage.assert_called_once()
                sleep.assert_called_once_with(1)
            device.run.assert_not_called()

    def test_shutter_wait_does_not_treat_disabled_control_as_ready(self):
        disabled = '<hierarchy><node content-desc="사진 촬영" clickable="true" enabled="false" bounds="[0,0][100,100]"/></hierarchy>'
        enabled = disabled.replace('enabled="false"', 'enabled="true"')
        device = Mock()
        device.dump.side_effect = [disabled, enabled]
        device.viewport.return_value = (0, 0, 100, 100)
        with patch.object(qa.time, 'monotonic', side_effect=[0, 1, 2]), patch.object(qa.time, 'sleep'):
            self.assertEqual(qa.wait_for_enabled_shutter(device, seconds=10), (50, 50))
        self.assertEqual(device.dump.call_count, 2)

    def test_unready_shutter_records_failure_without_clicking_it(self):
        device = Mock()
        storage = self.fixture()
        storage['body-frame.last-active-project-id.v1'] = qa.PROJECT_B
        device.storage.return_value = storage
        device.run.return_value = b'\xff\xd8' + b'x'*160 + b'\xff\xd9'
        device.activate.return_value = {'nativeActionCount': 1}
        device.dump.return_value = '<hierarchy />'
        with tempfile.TemporaryDirectory() as temporary, patch.object(qa, 'inspect_project_jpeg', return_value={'fullyDecoded': True}), patch.object(
            qa, 'wait_for_enabled_shutter', side_effect=RuntimeError('camera unavailable')
        ):
            directory = Path(temporary)
            with self.assertRaisesRegex(RuntimeError, 'camera unavailable'):
                qa.project_card_capture(device, self.app_dir, directory)
            evidence = json.loads((directory / 'project-card-capture-evidence.json').read_text())
        self.assertEqual(evidence['status'], 'failed')
        self.assertEqual(device.activate.call_args_list, [call(f'{qa.PROJECT_B_NAME} 프로젝트 촬영', search='below')])
        self.assertNotIn('shutterAction', evidence['steps'][0])

    def test_project_level_gallery_override_is_rejected_before_click(self):
        device = Mock()
        storage = self.fixture()
        projects = json.loads(storage['body-frame.projects.v1'])
        projects[0]['saveMode'] = 'local_only'  # This mode also writes the Android gallery.
        storage['body-frame.projects.v1'] = json.dumps(projects)
        device.storage.return_value = storage
        with tempfile.TemporaryDirectory() as temporary:
            with self.assertRaisesRegex(RuntimeError, 'two synthetic projects'):
                qa.project_card_capture(device, self.app_dir, Path(temporary))
        device.activate.assert_not_called()
        device.run.assert_not_called()

    def test_original_or_preview_mutation_between_snapshots_fails_before_next_card(self):
        for media_folder in ('photos', 'photo-previews'):
            device = Mock()
            storage = self.fixture()
            b_selected = dict(storage, **{'body-frame.last-active-project-id.v1': qa.PROJECT_B})
            device.dump.return_value = '<hierarchy />'
            device.activate.return_value = {'nativeActionCount': 1}
            state = {'second_snapshot': False, 'reads': 0}
            def image_bytes(*args, **kwargs):
                path = args[-1]
                changed = state['second_snapshot'] and f'files/{media_folder}/' in path and path.endswith('photo-qa-demo-photo-1.jpg')
                return b'\xff\xd8' + (b'y' if changed else b'x')*160 + b'\xff\xd9'
            device.run.side_effect = image_bytes
            before = qa.capture_photo_map(storage)
            photo_b = self.new_photo(qa.PROJECT_B, 'qa-new-b', 1)
            after = dict(before, **{'qa-new-b': photo_b})
            after_storage = self.storage_with_photos(self.storage_with_cover(storage, qa.PROJECT_B, 'qa-new-b'), after, qa.PROJECT_B)
            def read_storage():
                state['reads'] += 1
                if state['reads'] == 3:
                    state['second_snapshot'] = True
                return [storage, b_selected, after_storage][state['reads'] - 1]
            device.storage.side_effect = read_storage
            with self.subTest(media_folder=media_folder), tempfile.TemporaryDirectory() as temporary, patch.object(qa, 'wait_for_enabled_shutter'), \
                    patch.object(qa, 'inspect_project_jpeg', return_value={'fullyDecoded': True}), \
                    patch.object(qa.time, 'sleep'), \
                    patch.object(qa, 'wait_for_capture_delta', return_value=(after, photo_b, after_storage)):
                with self.assertRaisesRegex(RuntimeError, 'Photo or preview changed between storage verification snapshots'):
                    qa.project_card_capture(device, self.app_dir, Path(temporary))
                evidence = json.loads((Path(temporary) / 'project-card-capture-evidence.json').read_text())
            self.assertTrue(state['second_snapshot'])
            self.assertEqual(evidence['status'], 'failed')
            device.open.assert_not_called()
            self.assertEqual(len(device.activate.call_args_list), 2)

    def test_success_path_clicks_b_then_a_and_verifies_both(self):
        device = Mock()
        storage = self.fixture()
        b_selected = dict(storage, **{'body-frame.last-active-project-id.v1': qa.PROJECT_B})
        a_selected = dict(storage, **{'body-frame.last-active-project-id.v1': qa.PROJECT})
        device.run.return_value = b'\xff\xd8' + b'x'*160 + b'\xff\xd9'
        def activate(label, **kwargs):
            if label.endswith('프로젝트 촬영'):
                folder = device.capture_directory / 'diagnostics' / 'project-submit-search'
                folder.mkdir(parents=True, exist_ok=True)
                (folder / 'step-00.xml').write_text(label, encoding='utf-8')
                device.search_diagnostics.append('diagnostics/project-submit-search/step-00.xml')
            return {'nativeActionCount': 1, 'method': 'AccessibilityNodeInfo.ACTION_CLICK', 'label': label}
        device.activate.side_effect = activate
        device.dump.return_value = '<hierarchy />'
        before = qa.capture_photo_map(storage)
        photo_b = self.new_photo(qa.PROJECT_B, 'qa-new-b', 1)
        after_b = dict(before, **{'qa-new-b': photo_b})
        photo_a = self.new_photo(qa.PROJECT, 'qa-new-a', 4)
        after_a = dict(after_b, **{'qa-new-a': photo_a})
        after_b_storage = self.storage_with_photos(self.storage_with_cover(storage, qa.PROJECT_B, 'qa-new-b'), after_b, qa.PROJECT_B)
        after_a_storage = self.storage_with_photos(self.storage_with_cover(after_b_storage, qa.PROJECT, 'qa-new-a'), after_a, qa.PROJECT)
        device.storage.side_effect = [storage, b_selected, after_b_storage, a_selected, after_a_storage]
        with tempfile.TemporaryDirectory() as temporary, patch.object(qa, 'wait_for_enabled_shutter'), \
                patch.object(qa, 'inspect_project_jpeg', return_value=dict(codec='mjpeg', width=360, height=480, decodedFrames=1, fullyDecoded=True)), \
                patch.object(qa.time, 'sleep'), patch.object(
                    qa, 'wait_for_capture_delta', side_effect=[(after_b, photo_b, after_b_storage), (after_a, photo_a, after_a_storage)]):
            evidence = qa.project_card_capture(device, self.app_dir, Path(temporary))
            qa.validate_project_capture_evidence(evidence, Path(temporary), self.app_dir)
            broken = []
            invalid = json.loads(json.dumps(evidence)); invalid['steps'][0]['secondSnapshot'] = {}; broken.append(invalid)
            invalid = json.loads(json.dumps(evidence)); del invalid['steps'][0]['savedPhotoDigest']['sha256']; broken.append(invalid)
            invalid = json.loads(json.dumps(evidence)); del invalid['steps'][1]['secondSnapshot']['files']['qa-new-b']['preview']['decode']; broken.append(invalid)
            invalid = json.loads(json.dumps(evidence)); invalid['steps'][0]['projectId'] = qa.PROJECT; broken.append(invalid)
            invalid = json.loads(json.dumps(evidence)); invalid['steps'][1]['sequence'] = 3; broken.append(invalid)
            invalid = json.loads(json.dumps(evidence)); invalid['steps'][0]['projectsAfter'][qa.PROJECT_B]['coverPhotoId'] = 'wrong'; broken.append(invalid)
            for invalid in broken:
                with self.subTest(invalid=invalid), self.assertRaises(RuntimeError):
                    qa.validate_project_capture_evidence(invalid, Path(temporary), self.app_dir)
            for step in evidence['steps']:
                selection = Path(temporary) / step['selectionEvidenceDirectory']
                self.assertTrue((selection / step['searchDiagnostics'][0]).exists())
                self.assertEqual((selection / step['searchDiagnostics'][0]).read_text(encoding='utf-8'),
                                 f"{qa.PROJECT_B_NAME if step['projectId'] == qa.PROJECT_B else qa.PROJECT_A_NAME} 프로젝트 촬영")
            self.assertNotEqual(evidence['steps'][0]['selectionEvidenceDirectory'], evidence['steps'][1]['selectionEvidenceDirectory'])
            self.assertTrue((Path(temporary) / evidence['steps'][0]['savedPhotoDigest']['artifact']).exists())
            self.assertTrue((Path(temporary) / evidence['steps'][0]['savedPreviewDigest']['artifact']).exists())
        self.assertEqual(evidence['status'], 'partial')
        self.assertTrue(evidence['appStorageVerified'])
        self.assertFalse(evidence['queueCompletionVerified'])
        self.assertFalse(evidence['deviceAlbumVerified'])
        self.assertFalse(evidence['physicalDeviceVerified'])
        self.assertTrue(evidence['originalPhotosUnchanged'])
        self.assertEqual(device.activate.call_args_list, [
            call(f'{qa.PROJECT_B_NAME} 프로젝트 촬영', search='below'), call('사진 촬영'),
            call(f'{qa.PROJECT_A_NAME} 프로젝트 촬영', search='below'), call('사진 촬영')])
        device.open.assert_called_once_with('studio', restart=False)
        self.assertEqual([step['savedPhoto']['projectId'] for step in evidence['steps']], [qa.PROJECT_B, qa.PROJECT])
        self.assertTrue(all(step['savedAndVerified'] for step in evidence['steps']))
        self.assertTrue(all(step['saveMessageObserved'] is False for step in evidence['steps']))
        self.assertTrue(all(step['saveCallbackObserved'] is False for step in evidence['steps']))
        self.assertTrue(all(step['queueCompletionVerified'] is False for step in evidence['steps']))
        self.assertTrue(all('secondSnapshot' in step for step in evidence['steps']))

    def test_b_preview_changed_between_a_snapshots_is_rejected(self):
        device = Mock()
        storage = self.fixture()
        b_selected = dict(storage, **{'body-frame.last-active-project-id.v1': qa.PROJECT_B})
        a_selected = dict(storage, **{'body-frame.last-active-project-id.v1': qa.PROJECT})
        device.dump.return_value = '<hierarchy />'
        device.activate.return_value = {'nativeActionCount': 1}
        state = {'reads': 0, 'a_second_snapshot': False}
        def image_bytes(*args, **kwargs):
            path = args[-1]
            changed = state['a_second_snapshot'] and f'files/photo-previews/{qa.PROJECT_B}/' in path
            return b'\xff\xd8' + (b'y' if changed else b'x')*160 + b'\xff\xd9'
        device.run.side_effect = image_bytes
        before = qa.capture_photo_map(storage)
        photo_b = self.new_photo(qa.PROJECT_B, 'qa-new-b', 1)
        after_b = dict(before, **{'qa-new-b': photo_b})
        photo_a = self.new_photo(qa.PROJECT, 'qa-new-a', 4)
        after_a = dict(after_b, **{'qa-new-a': photo_a})
        b_storage = self.storage_with_photos(self.storage_with_cover(storage, qa.PROJECT_B, 'qa-new-b'), after_b, qa.PROJECT_B)
        a_storage = self.storage_with_photos(self.storage_with_cover(b_storage, qa.PROJECT, 'qa-new-a'), after_a, qa.PROJECT)
        def read_storage():
            state['reads'] += 1
            if state['reads'] == 5:
                state['a_second_snapshot'] = True
            return [storage, b_selected, b_storage, a_selected, a_storage][state['reads'] - 1]
        device.storage.side_effect = read_storage
        with tempfile.TemporaryDirectory() as temporary, patch.object(qa, 'wait_for_enabled_shutter'), \
                patch.object(qa, 'inspect_project_jpeg', return_value={'fullyDecoded': True}), \
                patch.object(qa.time, 'sleep'), \
                patch.object(qa, 'wait_for_capture_delta', side_effect=[(after_b, photo_b, b_storage), (after_a, photo_a, a_storage)]):
            with self.assertRaisesRegex(RuntimeError, 'Photo or preview changed between storage verification snapshots'):
                qa.project_card_capture(device, self.app_dir, Path(temporary))
        self.assertTrue(state['a_second_snapshot'])

    def test_scenario_without_apk_trust_never_accesses_android_device(self):
        device = Mock()
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            apk = folder / 'qa.apk'
            apk.write_bytes(b'APK')
            argv = ['capture-android-qa.py', '--apk', str(apk), '--output', str(folder / 'out'),
                    '--scenario', 'project-capture']
            with patch('sys.argv', argv), patch.object(qa, 'Device', return_value=device):
                with self.assertRaisesRegex(RuntimeError, 'verified exact APK'):
                    qa.main()
            manifest = json.loads((folder / 'out' / 'capture-manifest.json').read_text())
        self.assertIn('verified exact APK', manifest['fatalError'])
        self.assertEqual(manifest['projectCaptureVerification']['outcome'], 'failed')
        device.shell.assert_not_called()
        device.run.assert_not_called()

    def test_unverified_network_stops_before_apk_install_and_records_evidence(self):
        device = Mock()
        device.shell.return_value = ''
        device.run.return_value = ''
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            apk = folder / 'qa.apk'
            apk.write_bytes(b'APK')
            trust = folder / 'trust.json'
            trust.write_text(json.dumps(self.trust(qa.hashlib.sha256(b'APK').hexdigest())))
            argv = ['capture-android-qa.py', '--apk', str(apk), '--output', str(folder / 'out'),
                    '--trust-manifest', str(trust), '--scenario', 'project-capture']
            with patch('sys.argv', argv), patch.object(qa, 'Device', return_value=device), \
                    patch.object(qa, 'verify_project_capture_emulator'), patch.object(qa, 'disable_wifi_for_android_qa'), patch.object(
                        qa, 'wait_for_project_capture_network_off', return_value={'verified': False, 'noCurrentNetworks': False}):
                with self.assertRaisesRegex(RuntimeError, 'network isolation could not be verified'):
                    qa.main()
            manifest = json.loads((folder / 'out' / 'capture-manifest.json').read_text())
        self.assertFalse(manifest['networkEvidence']['verified'])
        self.assertIn('not independently verified', manifest['network'])
        self.assertNotIn('verified twice', manifest['network'])
        self.assertEqual(manifest['projectCaptureVerification']['outcome'], 'failed')
        self.assertFalse(any(item.args and item.args[0] == 'install' for item in device.run.call_args_list))
        device.seed.assert_not_called()

    def test_failed_capture_contributes_failure_to_manifest_and_exit(self):
        device = Mock()
        device.shell.return_value = ''
        device.run.return_value = ''
        device.seed.return_value = self.app_dir
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            apk = folder / 'qa.apk'
            apk.write_bytes(b'APK')
            trust = folder / 'trust.json'
            trust.write_text(json.dumps(self.trust(qa.hashlib.sha256(b'APK').hexdigest())))
            argv = ['capture-android-qa.py', '--apk', str(apk), '--output', str(folder / 'out'),
                    '--trust-manifest', str(trust), '--scenario', 'project-capture']
            with patch('sys.argv', argv), patch.object(qa, 'Device', return_value=device), \
                    patch.object(qa, 'verify_project_capture_emulator') as guard, \
                    patch.object(qa, 'disable_wifi_for_android_qa'), \
                    patch.object(qa, 'wait_for_project_capture_network_off', return_value={'verified': True}), \
                    patch.object(qa, 'prepare_native_hierarchy', return_value={}), \
                    patch.object(qa, 'recover_launcher_anr', return_value={}), \
                    patch.object(qa, 'wait_for_visual_profile'), \
                    patch.object(qa, 'capture', return_value={'status': 'failed', 'error': 'camera unavailable'}):
                with self.assertRaisesRegex(SystemExit, '1 requested native captures failed'):
                    qa.main()
            manifest = json.loads((folder / 'out' / 'capture-manifest.json').read_text())
        guard.assert_called_once_with(device, require_clean_install=True)
        device.seed.assert_called_once_with(True, multi_project=True)
        self.assertEqual((manifest['captured'], manifest['failed']), (0, 1))
        self.assertEqual(manifest['captures'][0]['error'], 'camera unavailable')
        self.assertFalse(manifest['projectCaptureVerification']['appStorageVerified'])
        self.assertEqual(manifest['projectCaptureVerification']['outcome'], 'failed')

    def test_successful_storage_evidence_remains_partial_in_manifest(self):
        device = Mock()
        device.shell.return_value = ''
        device.run.return_value = ''
        device.seed.return_value = self.app_dir
        action = dict(status='partial', appStorageVerified=True, queueCompletionVerified=False,
                      steps=[dict(savedAndVerified=True, secondSnapshot={}),
                             dict(savedAndVerified=True, secondSnapshot={})])
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            apk = folder / 'qa.apk'
            apk.write_bytes(b'APK')
            trust = folder / 'trust.json'
            trust.write_text(json.dumps(self.trust(qa.hashlib.sha256(b'APK').hexdigest())))
            argv = ['capture-android-qa.py', '--apk', str(apk), '--output', str(folder / 'out'),
                    '--trust-manifest', str(trust), '--scenario', 'project-capture']
            with patch('sys.argv', argv), patch.object(qa, 'Device', return_value=device), \
                    patch.object(qa, 'verify_project_capture_emulator'), \
                    patch.object(qa, 'disable_wifi_for_android_qa'), \
                    patch.object(qa, 'wait_for_project_capture_network_off', return_value={'verified': True}), \
                    patch.object(qa, 'prepare_native_hierarchy', return_value={}), \
                    patch.object(qa, 'recover_launcher_anr', return_value={}), \
                    patch.object(qa, 'wait_for_visual_profile'), \
                    patch.object(qa, 'validate_project_capture_evidence') as validate, \
                    patch.object(qa, 'capture', return_value={'status': 'captured', 'actionEvidence': action}):
                qa.main()
            manifest = json.loads((folder / 'out' / 'capture-manifest.json').read_text())
        validate.assert_called_once()
        verification = manifest['projectCaptureVerification']
        self.assertEqual(verification['outcome'], 'partial')
        self.assertTrue(verification['appStorageVerified'])
        self.assertFalse(verification['queueCompletionVerified'])
        self.assertFalse(verification['deviceAlbumVerified'])
        self.assertFalse(verification['physicalDeviceVerified'])
        self.assertIn('verified twice before app launch', manifest['network'])
        self.assertIn('continuous isolation not verified', manifest['network'])
        self.assertNotIn('mobile data disabled', manifest['network'])
        self.assertIn('later changes are unverified', verification['integrityScope'])
        self.assertEqual((manifest['captured'], manifest['failed']), (1, 0))

    def test_incomplete_capture_evidence_fails_in_manifest(self):
        device = Mock()
        device.shell.return_value = ''
        device.run.return_value = ''
        device.seed.return_value = self.app_dir
        partial = dict(status='partial', appStorageVerified=True, queueCompletionVerified=False,
                       steps=[dict(savedAndVerified=True, secondSnapshot={}),
                              dict(savedAndVerified=True, secondSnapshot={})])
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            apk = folder / 'qa.apk'
            apk.write_bytes(b'APK')
            trust = folder / 'trust.json'
            trust.write_text(json.dumps(self.trust(qa.hashlib.sha256(b'APK').hexdigest())))
            argv = ['capture-android-qa.py', '--apk', str(apk), '--output', str(folder / 'out'),
                    '--trust-manifest', str(trust), '--scenario', 'project-capture']
            with patch('sys.argv', argv), patch.object(qa, 'Device', return_value=device), \
                    patch.object(qa, 'verify_project_capture_emulator'), \
                    patch.object(qa, 'disable_wifi_for_android_qa'), \
                    patch.object(qa, 'wait_for_project_capture_network_off', return_value={'verified': True}), \
                    patch.object(qa, 'prepare_native_hierarchy', return_value={}), \
                    patch.object(qa, 'recover_launcher_anr', return_value={}), \
                    patch.object(qa, 'wait_for_visual_profile'), \
                    patch.object(qa, 'capture', return_value={'status': 'captured', 'actionEvidence': partial}):
                with self.assertRaisesRegex(SystemExit, '1 requested native captures failed'):
                    qa.main()
            manifest = json.loads((folder / 'out' / 'capture-manifest.json').read_text())
        self.assertEqual(manifest['projectCaptureVerification']['outcome'], 'failed')
        self.assertFalse(manifest['projectCaptureVerification']['appStorageVerified'])
        self.assertIn('evidence rejected', manifest['captures'][0]['error'])


class KnownBelowSearchTest(unittest.TestCase):
    def test_known_below_submit_search_keeps_scrolling_down_past_generic_three_swipe_limit(self):
        absent='<hierarchy><node text="form"/></hierarchy>'
        present='<hierarchy><node content-desc="프로젝트 만들기" clickable="true" enabled="true" bounds="[32,800][688,896]"/></hierarchy>'
        device=qa.Device();device.viewport=Mock(return_value=(0,48,720,1552));device.dump=Mock(side_effect=[absent]*5+[present])
        device.scroll_down=Mock(return_value=True);device.search_snapshot=Mock(return_value=None)
        self.assertEqual(device.find_control('프로젝트 만들기',search='below'),(360,848))
        self.assertEqual(device.scroll_down.call_count,5)
        self.assertTrue(all(call.kwargs=={'reverse':False} for call in device.scroll_down.call_args_list))

    def test_known_below_search_reverses_only_for_explicit_above_viewport_evidence(self):
        above='<hierarchy><node content-desc="프로젝트 만들기" clickable="true" enabled="true" bounds="[32,0][688,43]"/></hierarchy>'
        visible=above.replace('[32,0][688,43]','[32,100][688,196]')
        device=qa.Device();device.viewport=Mock(return_value=(0,48,720,1552));device.dump=Mock(side_effect=[above,visible]);device.scroll_down=Mock(return_value=True);device.search_snapshot=Mock(return_value=None)
        self.assertEqual(device.find_control('프로젝트 만들기',search='below'),(360,148));device.scroll_down.assert_called_once_with(reverse=True)

    def test_known_below_diagnostic_writes_neutral_step_png_xml_and_json(self):
        with tempfile.TemporaryDirectory() as temp:
            device=qa.Device();device.capture_directory=Path(temp);device.search_diagnostics=[]
            device.run=Mock(return_value=b'\x89PNG\r\n\x1a\n'+b'fixture')
            record=device.search_snapshot('프로젝트 만들기',0,'<hierarchy/>',(0,48,720,1552),'searching')
            folder=Path(temp)/'diagnostics/project-submit-search'
            self.assertTrue(all((folder/('step-00.'+suffix)).exists() for suffix in ['png','xml','json']))
            self.assertNotIn('failure',record['png']);self.assertEqual(record['state'],'searching')


class ImeVisibilityTest(unittest.TestCase):
    # Reduced from the API 29 Google APIs AVD's three submit-keyboard-before dumps.
    displays29="""  mCurrentFocus=Window{ab67015 u0 com.haebi.photoguide/com.haebi.photoguide.MainActivity}
      InsetsSource type=TYPE_UNKNOWN_10 frame=[0,1006][720,1600] visible=false
"""
    windows29="""  Window #4 Window{aa15006 u0 InputMethod}:
    mDisplayId=0
    mOwnerUid=10132 mShowToOwnerOnly=true package=com.google.android.inputmethod.latin appop=NONE
    mAttrs={(0,0)(fillxfill) gr=BOTTOM CENTER_VERTICAL sim={adjust=pan forwardNavigation} ty=INPUT_METHOD fmt=TRANSPARENT}
    mIsImWindow=true mIsWallpaper=false
    mViewVisibility=0x0 mHaveFrame=true mObscured=false
    mHasSurface=true isReadyForDisplay()=true mWindowRemovalAllowed=false
    WindowStateAnimator{37d162f InputMethod}:
       mAnimationIsEntrance=true      mSurface=Surface(name=InputMethod)/@0x5ef43c
      Surface: shown=true layer=0 alpha=1.0 rect=(0.0,0.0) 720 x 1552
      mDrawState=HAS_DRAWN       mLastHidden=false
    isOnScreen=true
    isVisible=true
  Window #5 Window{ab67015 u0 com.haebi.photoguide/com.haebi.photoguide.MainActivity}:
    isOnScreen=true
    isVisible=true
  mInputMethodTarget in display# 0 Window{ab67015 u0 com.haebi.photoguide/com.haebi.photoguide.MainActivity}
  mInputMethodWindow=Window{aa15006 u0 InputMethod}
"""
    method29="""  mCurMethodId=com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME
  mCurId=com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME mHaveConnection=true
  mCurTokenDisplayId=0
  mShowRequested=true mInputShown=true
  mDecorViewVisible=true mDecorViewWasVisible=true mWindowVisible=true mInShowWindow=false
  mInputStarted=true mInputViewStarted=true mCandidatesViewStarted=false
  mInputEditorInfo:
    inputType=0x4001 imeOptions=0xc000006 privateImeOptions=null
    packageName=com.haebi.photoguide fieldId=306 fieldName=null
  mShowInputRequested=true
  mIsInputViewShown=true mStatusIcon=0
"""

    def test_api29_actual_drawn_keyboard_allows_direct_submit_without_back(self):
        device=qa.Device()
        dumps={('dumpsys','window','displays'):self.displays29,('dumpsys','window','windows'):self.windows29,
               ('dumpsys','input_method'):self.method29,('getprop','ro.build.version.sdk'):'29\n'}
        device.shell=Mock(side_effect=lambda *args,**kwargs:dumps[args])
        device.activate=Mock(return_value={'nativeActionCount':1});device.ready=Mock()
        device.storage=Mock(return_value={'body-frame.projects.v1':json.dumps([{'name':'QA_keyboard_large_font'}])})
        evidence=qa.creation_submit(device)['imeVisibilityEvidence']['before']
        self.assertIs(evidence['visible'],True)
        self.assertEqual(evidence['source'],'WindowManager.InputMethodWindow')
        device.activate.assert_called_once_with('프로젝트 만들기',prequery=False)
        self.assertFalse(any(item.args[:2]==('input','keyevent') for item in device.shell.call_args_list))

    def test_api29_requires_one_current_drawn_ime_window_and_matching_editor(self):
        for old,new in [('ty=INPUT_METHOD','ty=INPUT_METHOD_DIALOG'),('mIsImWindow=true','mIsImWindow=false'),
                        ('mDisplayId=0','mDisplayId=1'),('package=com.google.android.inputmethod.latin','package=other'),
                        ('mViewVisibility=0x0','mViewVisibility=0x8'),('mHasSurface=true','mHasSurface=false'),
                        ('Surface(name=InputMethod)','Surface(name=other)'),('shown=true','shown=false'),
                        ('alpha=1.0','alpha=0.0'),('HAS_DRAWN','DRAW_PENDING'),
                        ('isReadyForDisplay()=true','isReadyForDisplay()=false'),('isVisible=true',''),
                        ('isOnScreen=true','isOnScreen=false'),('isVisible=true','isVisible=true isVisible=false'),
                        ('mInputMethodWindow=Window{aa15006','mInputMethodWindow=Window{bbbbbbb'),
                        ('display# 0 Window{ab67015','display# 0 Window{aaaaaaa'),
                        ('  Window #5','  Window #3 Window{333 u0 InputMethod}:\n    isVisible=false\n  Window #5')]:
            with self.subTest(old=old,new=new):
                windows=self.windows29.replace(old,new,1)
                self.assertIsNone(qa.actual_ime_visibility(self.displays29,self.method29,windows,'29')['visible'])
        for method in ['mShowRequested=true mInputShown=true',self.method29.replace('mWindowVisible=true','mWindowVisible=false'),
                       self.method29.replace('mInputViewStarted=true','mInputViewStarted=false'),
                       self.method29.replace('packageName=com.haebi.photoguide','packageName=com.haebi.photoguide.other'),
                       self.method29.replace('inputType=0x4001','inputType=0x0')]:
            with self.subTest(method=method):
                self.assertIsNone(qa.actual_ime_visibility(self.displays29,method,self.windows29,'29')['visible'])
        for sdk in ('','30','37'):
            self.assertIsNone(qa.actual_ime_visibility(self.displays29,self.method29,self.windows29,sdk)['visible'])

    def test_actual_sources_and_bad_or_conflicting_fields_never_fall_through_to_window(self):
        def observe(displays='',suffix=''):
            return qa.actual_ime_visibility(self.displays29+displays,self.method29+suffix,self.windows29,'29')
        self.assertIs(observe(suffix='mImeWindowVis=Active')['visible'],False)
        for value in ('mImeWindowVis=', 'mImeWindowVis: Active', 'mImeWindowVis=Unknown',
                      'mImeWindowVis=Active|Visible mImeWindowVis=Active','mImeWindowVis=0x3 mImeWindowVis=0x1'):
            with self.subTest(value=value):self.assertIsNone(observe(suffix=value)['visible'])
        for source in ('InsetsSource: {mType=ime mVisible=false}', 'InsetsSource type=ITYPE_IME frame=[0,1006][720,1600] visible=false'):
            with self.subTest(source=source):
                self.assertIs(observe(source,'mImeWindowVis=0x3')['visible'],False)
                self.assertIs(observe(source.replace('false','true'))['visible'],True)
                self.assertIsNone(observe(source.replace('false','broken'))['visible'])
                self.assertIsNone(observe(source+'\n'+source.replace('false','true'))['visible'])

    def test_hidden_window_source_overrides_stale_requested_input_flags(self):
        state=qa.actual_ime_visibility('InsetsSource: {mType=ime mVisible=false}', 'mInputShown=true isInputViewShown=true')
        self.assertIs(state['visible'],False)
        self.assertEqual(state['source'],'WindowManager.InsetsSource.ime')

    def test_verified_actual_status_bit_fallback_distinguishes_active_from_visible(self):
        self.assertIs(qa.actual_ime_visibility('', 'mInputShown=true mImeWindowVis=0x1')['visible'],False)
        self.assertIs(qa.actual_ime_visibility('', 'mInputShown=false mImeWindowVis=0x3')['visible'],True)

    def test_android8_symbolic_ime_bits_distinguish_active_from_visible(self):
        for value, visible, bits in [('Active', False, 1), ('Visible', True, 2),
                                     ('Active|Visible', True, 3), ('Visible|Active', True, 3)]:
            with self.subTest(value=value):
                evidence=qa.actual_ime_visibility('', ' mImeWindowVis='+value+'\n mInputShown=false\n')
                self.assertIs(evidence['visible'],visible)
                self.assertEqual(evidence['statusBits'],bits)
                self.assertEqual(evidence['source'],'InputMethodManagerService.mImeWindowVis')
                self.assertEqual(evidence['statusEncoding'],'symbolic')

    def test_symbolic_ime_values_fail_closed_on_unknown_truncated_or_conflicting_bits(self):
        for value in ['', 'NotVisible', 'Invisible', 'Active|Invisible', 'Active|Active',
                      'Active|', '|Visible', 'Active|Visible|', 'Active | Visible', '0x3|Unknown',
                      'Active|Visible mImeWindowVis=Active', 'Visible mImeWindowVis=Visible',
                      'Active|Visible mImeWindowVis=0x3', '0x3 mImeWindowVis=0x1',
                      '0x3 mImeWindowVis=bogus']:
            with self.subTest(value=value):
                self.assertIsNone(qa.actual_ime_visibility('', 'mImeWindowVis='+value+'\n')['visible'])
        self.assertIs(qa.actual_ime_visibility('', 'mImeWindowVis=0x3 mImeWindowVis=3')['visible'],True)

    def test_absent_actual_fields_never_turn_requested_false_into_hidden_proof(self):
        self.assertIsNone(qa.actual_ime_visibility('', 'mInputShown=false')['visible'])

    def test_guard_accepts_real_hide_even_while_requested_flag_stays_true(self):
        state={'visible':True};device=qa.Device()
        def shell(*args,**kwargs):
            if args==('input','keyevent','KEYCODE_BACK'):state['visible']=False;return ''
            if args==('dumpsys','window','displays'):return 'InsetsSource: {mType=ime mVisible='+str(state['visible']).lower()+'}'
            if args==('dumpsys','input_method'):return 'mInputShown=true mImeWindowVis='+('0x3' if state['visible'] else '0x1')
            return ''
        device.shell=Mock(side_effect=shell)
        evidence=qa.ensure_keyboard_hidden(device)
        self.assertTrue(evidence['hiddenConfirmed']);self.assertTrue(evidence['keyboardWasShown'])
        self.assertEqual(sum(call.args==('input','keyevent','KEYCODE_BACK') for call in device.shell.call_args_list),1)

    def test_unknown_actual_visibility_fails_before_back(self):
        device=qa.Device();device.shell=Mock(return_value='mInputShown=false')
        with self.assertRaises(RuntimeError):qa.ensure_keyboard_hidden(device)
        self.assertFalse(any(call.args==('input','keyevent','KEYCODE_BACK') for call in device.shell.call_args_list))

    def test_symbolic_unknown_or_contradictory_never_authorizes_back(self):
        for value in ('', 'NotVisible', 'Active|Visible|Unknown', 'Active|Visible mImeWindowVis=Active'):
            device=qa.Device()
            device.shell=Mock(side_effect=lambda *args,**kwargs: 'mImeWindowVis='+value+'\n' if args==('dumpsys','input_method') else '')
            with self.subTest(value=value),self.assertRaisesRegex(RuntimeError,'visibility is unknown'):
                qa.ensure_keyboard_hidden(device)
            self.assertFalse(any(item.args==('input','keyevent','KEYCODE_BACK') for item in device.shell.call_args_list))

    def test_symbolic_visible_then_active_confirms_hide_after_one_back(self):
        state={'visible':True};device=qa.Device()
        def shell(*args,**kwargs):
            if args==('input','keyevent','KEYCODE_BACK'):state['visible']=False;return ''
            if args==('dumpsys','input_method'):
                return 'mImeWindowVis='+('Active|Visible' if state['visible'] else 'Active')+'\n'
            return ''
        device.shell=Mock(side_effect=shell)
        evidence=qa.ensure_keyboard_hidden(device)
        self.assertTrue(evidence['hiddenConfirmed'])
        self.assertTrue(evidence['keyboardWasShown'])
        self.assertEqual(sum(item.args==('input','keyevent','KEYCODE_BACK') for item in device.shell.call_args_list),1)

    def test_symbolic_active_without_visible_confirms_hidden_without_back(self):
        device=qa.Device();device.shell=Mock(side_effect=lambda *args,**kwargs:
            'mImeWindowVis=Active\n' if args==('dumpsys','input_method') else '')
        evidence=qa.ensure_keyboard_hidden(device)
        self.assertTrue(evidence['hiddenConfirmed'])
        self.assertFalse(evidence['keyboardWasShown'])
        self.assertFalse(any(item.args==('input','keyevent','KEYCODE_BACK') for item in device.shell.call_args_list))

    def test_android8_symbolic_visible_allows_direct_submit_without_physical_back(self):
        device=qa.Device();device.shell=Mock(side_effect=lambda *args,**kwargs:
            'mImeWindowVis=Active|Visible\n' if args==('dumpsys','input_method') else '')
        device.activate=Mock(return_value={'nativeActionCount':1});device.ready=Mock()
        device.storage=Mock(return_value={'body-frame.projects.v1':json.dumps([{'id':'created','name':'QA_keyboard_large_font'}])})
        evidence=qa.creation_submit(device)
        self.assertTrue(evidence['keyboardVisibleBeforeActivation'])
        device.activate.assert_called_once_with('프로젝트 만들기',prequery=False)
        self.assertFalse(any(item.args[:2]==('input','keyevent') for item in device.shell.call_args_list))


class FreshHierarchyTest(unittest.TestCase):
    @patch.dict(qa.os.environ, EXPECTED_ANDROID_SDK='28')
    def test_android9_reconnects_only_for_an_explicit_first_read_failure_before_any_action(self):
        failed = ('BODY_FRAME_QA_HIERARCHY_FAILED java.io.IOException: '
                  'BODY_FRAME_QA_NO_ROOT_BEFORE_ACTION')
        label = '전체 수치 기록 보기'
        device = qa.Device()
        device.native_hierarchy_jar = '/data/local/tmp/qa.jar'
        with patch.object(qa.time, 'sleep'), patch.object(device, '_dump_once', side_effect=[
                RuntimeError(failed), '<hierarchy/>']) as read:
            self.assertEqual(device.dump(click_label=label), '<hierarchy/>')
            self.assertEqual([c.args for c in read.call_args_list], [(label,), (label,)])
        for error, limit in [(RuntimeError(failed), 2), (qa.AdbTransportError(failed), 1),
                             (RuntimeError(failed + '\nBODY_FRAME_QA_HIERARCHY_CLICKED'), 1),
                             (RuntimeError(failed + '\nBODY_FRAME_QA_HIERARCHY_DISCONNECT_FAILED'), 1),
                             (RuntimeError('Ambiguous exact-label accessibility targets'), 1)]:
            with self.subTest(error=error), patch.object(qa.time, 'sleep'), \
                    patch.object(device, '_dump_once', side_effect=error) as read:
                with self.assertRaises(RuntimeError):
                    device.dump(click_label=label)
                self.assertEqual(read.call_count, limit)

    @patch.dict(qa.os.environ, EXPECTED_ANDROID_SDK='28')
    def test_android9_transient_root_loss_can_recover_but_never_replays_a_click(self):
        timeout = RuntimeError('BODY_FRAME_QA_HIERARCHY_FAILED java.io.IOException: '
                               'No refreshed visible active-window root within 8 seconds')
        fresh = '<hierarchy><node text="프로젝트 이름"/></hierarchy>'
        device = qa.Device()
        device.native_hierarchy_jar = '/data/local/tmp/qa.jar'
        with patch.object(qa.time, 'sleep'), \
                patch.object(device, '_dump_once', side_effect=[timeout, timeout, fresh]):
            self.assertEqual(device.dump(), fresh)
        for label, limit in [(None, 4), ('프로젝트 만들기', 1)]:
            with self.subTest(label=label), patch.object(qa.time, 'sleep'), \
                    patch.object(device, '_dump_once', side_effect=timeout) as read:
                with self.assertRaisesRegex(RuntimeError, 'No refreshed visible'):
                    device.dump(click_label=label)
                self.assertEqual(read.call_count, limit)

    @patch.dict(qa.os.environ, EXPECTED_ANDROID_SDK='35')
    def test_one_new_connection_only_for_read_only_root_timeout(self):
        timeout='BODY_FRAME_QA_HIERARCHY_FAILED java.io.IOException: No refreshed visible active-window root within 8 seconds'
        device=qa.Device();device.native_hierarchy_jar='/data/local/tmp/qa.jar'
        paths=[]
        def shell(*args,**kwargs):
            if args[0]=='env':
                paths.append(args[-1])
                if len(paths)==1:raise RuntimeError(timeout)
                return 'BODY_FRAME_QA_HIERARCHY_DUMPED '+paths[-1]
            return ''
        device.shell=Mock(side_effect=shell)
        device.run=Mock(return_value='<hierarchy><node text="fresh"/></hierarchy>')
        self.assertIn('fresh',device.dump())
        self.assertEqual(len(set(paths)),2)
        device.run.assert_called_once_with('exec-out','cat',paths[1],timeout=15)
        self.assertEqual(device.last_hierarchy_evidence['sequence'],2)
        for label,error,attempts in [('프로젝트 만들기',RuntimeError(timeout),1),
                                     (None,RuntimeError(timeout + '\nBODY_FRAME_QA_HIERARCHY_DISCONNECT_FAILED'),1),
                                     (None,qa.AdbTransportError(timeout),1),
                                     (None,RuntimeError('missing acknowledgement'),1),
                                     (None,RuntimeError(timeout),2)]:
            with self.subTest(label=label,attempts=attempts):
                with patch.object(device,'_dump_once',side_effect=error) as observe:
                    with self.assertRaises(RuntimeError):device.dump(click_label=label)
                    self.assertEqual(observe.call_count,attempts)

    def test_legacy_exit_zero_without_dump_ack_never_reads_any_old_xml(self):
        device=qa.Device();device.shell=Mock(return_value='');device.run=Mock(return_value='<hierarchy/>')
        with self.assertRaises(RuntimeError):device.dump()
        device.run.assert_not_called()

    def test_fresh_native_output_requires_exact_ack_for_unique_path(self):
        device=qa.Device();device.native_hierarchy_jar='/data/local/tmp/qa.jar'
        def shell(*args,**kwargs):
            if args and args[0]=='env':return 'BODY_FRAME_QA_HIERARCHY_DUMPED '+args[-1]
            return ''
        device.shell=Mock(side_effect=shell);device.run=Mock(return_value='<hierarchy><node text="fresh"/></hierarchy>')
        self.assertIn('fresh',device.dump());self.assertIn('fresh',device.dump())
        paths=[call.args[-1] for call in device.shell.call_args_list if call.args[0]=='env']
        self.assertEqual(len(set(paths)),2)
        self.assertTrue(all('/data/local/tmp/body-frame-qa-' in path for path in paths))
        self.assertTrue(all(call.args[:5]==('env','CLASSPATH=/data/local/tmp/qa.jar','app_process','/system/bin','BodyFrameQaHierarchy') for call in device.shell.call_args_list if call.args[0]=='env'))

    def test_native_ack_for_different_path_is_rejected_without_read(self):
        device=qa.Device();device.native_hierarchy_jar='/data/local/tmp/qa.jar'
        device.shell=Mock(return_value='BODY_FRAME_QA_HIERARCHY_DUMPED /sdcard/old.xml');device.run=Mock()
        with self.assertRaises(RuntimeError):device.dump()
        device.run.assert_not_called()


def native_click_fixture(device, attributes, screenshot=None):
    import base64
    png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6CwoAAAAASUVORK5CYII=') if screenshot is None else screenshot
    state={}
    def shell(*args,**kwargs):
        if args[0]=='env':state['target']=args[5];return 'BODY_FRAME_QA_HIERARCHY_CLICKED '+args[5]
        return ''
    def read(*args,**kwargs):
        if kwargs.get('binary'):return png
        return '<hierarchy action="accessibility-click" requested-click-label="프로젝트 만들기" preclick-screenshot-path="'+state['target']+'.preclick.png" preclick-screenshot-at-ms="123" activation-policy="strict-full-visible" '+attributes+'/>'
    device.shell=Mock(side_effect=shell);device.run=Mock(side_effect=read)


class NativePreclickEvidenceTest(unittest.TestCase):
    def test_native_preclick_png_is_retained_with_hash_dimensions_and_explicit_visual_gate(self):
        with tempfile.TemporaryDirectory() as temp:
            device=qa.Device();device.capture_directory=Path(temp);device.native_hierarchy_jar='/data/local/tmp/qa.jar'
            native_click_fixture(device,'click-action-count="1" show-on-screen-action-count="0"')
            device.dump(click_label='프로젝트 만들기')
            record=device.last_hierarchy_evidence['preclickScreenshot']
            self.assertEqual([record['width'],record['height']],[1,1]);self.assertTrue(record['requiresVisualReview'])
            self.assertEqual(qa.hashlib.sha256((Path(temp)/record['png']).read_bytes()).hexdigest(),record['sha256'])
            self.assertEqual(record['activationPolicy'],'strict-full-visible')

    def test_failed_native_action_retains_connected_png_without_claiming_ack(self):
        import json
        with tempfile.TemporaryDirectory() as temp:
            device=qa.Device();device.capture_directory=Path(temp);device.native_hierarchy_jar='/data/local/tmp/qa.jar'
            native_click_fixture(device,'click-action-count="1" show-on-screen-action-count="0"')
            original=device.shell.side_effect
            def shell(*args,**kwargs):
                result=original(*args,**kwargs)
                if args[0]=='env':raise RuntimeError('Native ACTION_CLICK returned false')
                return result
            device.shell.side_effect=shell
            with self.assertRaisesRegex(RuntimeError,'returned false'):device.dump(click_label='프로젝트 만들기')
            record=json.loads(next((Path(temp)/'diagnostics/hierarchy-dumps').glob('dump-*.json')).read_text())
            self.assertFalse(record['acknowledged']);self.assertNotIn('nativeActionCount',record)
            self.assertTrue((Path(temp)/record['unacknowledgedPreclickScreenshot']['png']).exists())

    def test_ack_without_valid_native_preclick_png_fails_closed(self):
        device=qa.Device();device.native_hierarchy_jar='/data/local/tmp/qa.jar'
        native_click_fixture(device,'click-action-count="1"',screenshot=b'not png')
        with self.assertRaisesRegex(RuntimeError,'preclick.*PNG'):device.dump(click_label='프로젝트 만들기')


class NativeActivationTest(unittest.TestCase):
    def test_semantic_activation_uses_one_exact_native_click_request_without_coordinate_tap(self):
        device=qa.Device();device.native_hierarchy_jar='/data/local/tmp/qa.jar';device.find_control=Mock(return_value=(360,1470))
        native_click_fixture(device,'click-target-bounds="[34,1422][686,1518]" click-action-count="1"')
        result=device.activate('프로젝트 만들기',search='below')
        self.assertEqual(result['nativeActionCount'],1)
        calls=[call.args for call in device.shell.call_args_list if call.args[0]=='env']
        self.assertEqual(len(calls),1);self.assertEqual(calls[0][-2:],('--click-label','프로젝트 만들기'))
        self.assertFalse(any(call.args[:2]==('input','tap') for call in device.shell.call_args_list))

    def test_direct_semantic_activation_never_queries_or_physically_scrolls(self):
        device=qa.Device();device.native_hierarchy_jar='/data/local/tmp/qa.jar';device.find_control=Mock()
        native_click_fixture(device,'click-action-count="1" show-on-screen-action-count="1"')
        result=device.activate('프로젝트 만들기',prequery=False)
        device.find_control.assert_not_called()
        self.assertIsNone(result['prequeryPoint']);self.assertEqual(result['physicalPrequeryActionCount'],0)
        self.assertFalse(any(call.args[0]=='input' for call in device.shell.call_args_list))

    def test_semantic_activation_has_no_legacy_or_coordinate_fallback(self):
        device=qa.Device();device.shell=Mock();device.find_control=Mock()
        with self.assertRaises(RuntimeError):device.activate('프로젝트 만들기',search='below')
        device.shell.assert_not_called();device.find_control.assert_not_called()

    def test_direct_keyboard_submission_rejects_hidden_or_unknown_actual_ime(self):
        for visible in (False,None):
            device=Mock()
            with self.subTest(visible=visible),patch.object(qa,'record_ime_visibility',return_value={'visible':visible}):
                with self.assertRaisesRegex(RuntimeError,'must remain visible'):qa.creation_submit(device)
            device.activate.assert_not_called();device.shell.assert_not_called()

    def test_submission_activates_once_then_requires_exact_ui_and_persistence(self):
        import json
        device=Mock();device.activate.return_value={'nativeActionCount':1}
        device.storage.return_value={'body-frame.projects.v1':json.dumps([{'id':'created','name':'QA_keyboard_large_font'}])}
        with patch.object(qa,'record_ime_visibility',return_value={'visible':True,'source':'window-insets'}):result=qa.creation_submit(device)
        device.activate.assert_called_once_with('프로젝트 만들기',prequery=False);device.tap.assert_not_called();device.shell.assert_not_called()
        device.ready.assert_any_call(['QA_keyboard_large_font 프로젝트 열기'])
        self.assertTrue(result['projectPersisted']);self.assertEqual(result['submitActivation']['nativeActionCount'],1)
        self.assertEqual(result['physicalBackActionCount'],0);self.assertEqual(result['physicalDragActionCount'],0)


class NativeActionFailureEvidenceTest(unittest.TestCase):
    def test_native_guard_failure_preserves_xml_before_cleanup_without_ack_or_success_count(self):
        import json
        with tempfile.TemporaryDirectory() as temp:
            device=qa.Device();device.capture_directory=Path(temp);device.native_hierarchy_jar='/data/local/tmp/qa.jar';events=[]
            def shell(*args,**kwargs):
                if args[0]=='env':raise RuntimeError('Unique target count0')
                if args[0]=='rm':events.append('remove')
                return ''
            def read(*args,**kwargs):
                if kwargs.get('binary'):return b''
                events.append('preserve');return '<hierarchy candidate-count="0"/>'
            device.shell=Mock(side_effect=shell);device.run=Mock(side_effect=read)
            with self.assertRaises(RuntimeError):device.dump(click_label='프로젝트 만들기')
            folder=Path(temp)/'diagnostics/hierarchy-dumps'
            xml=next(folder.glob('*.unacknowledged.xml'));self.assertIn('candidate-count="0"',xml.read_text())
            record=json.loads(next(folder.glob('dump-*.json')).read_text())
            self.assertFalse(record['acknowledged']);self.assertNotIn('nativeActionCount',record)
            self.assertEqual(events,['remove','preserve','remove'])

    def test_native_show_action_count_is_separate_from_single_click_ack(self):
        device=qa.Device();device.native_hierarchy_jar='/data/local/tmp/qa.jar';device.find_control=Mock(return_value=(360,1470))
        native_click_fixture(device,'show-on-screen-action-count="1" click-action-count="1"')
        result=device.activate('프로젝트 만들기',search='below')
        self.assertEqual(result['nativeClickActionCount'],1);self.assertEqual(result['nativeShowOnScreenActionCount'],1)


    def test_success_ack_requires_recorded_exactly_one_click(self):
        for count in ('0','2',None):
            device=qa.Device();device.native_hierarchy_jar='/data/local/tmp/qa.jar'
            device.shell=Mock(side_effect=lambda *args,**kwargs:'BODY_FRAME_QA_HIERARCHY_CLICKED '+args[5] if args[0]=='env' else '')
            attr='' if count is None else ' click-action-count="'+count+'"'
            device.run=Mock(return_value='<hierarchy action="accessibility-click" requested-click-label="프로젝트 만들기"'+attr+'/>')
            with self.subTest(count=count),self.assertRaisesRegex(RuntimeError,'exactly one click'):device.dump(click_label='프로젝트 만들기')


class NativeAcquisitionSnapshotTest(unittest.TestCase):
    def test_failed_native_action_archives_each_attempt_before_remote_cleanup(self):
        import json
        with tempfile.TemporaryDirectory() as temp:
            device=qa.Device();device.capture_directory=Path(temp);device.native_hierarchy_jar='/data/local/tmp/qa.jar';state={};events=[]
            def shell(*args,**kwargs):
                if args[0]=='env':state['target']=args[5];raise RuntimeError('Unique target count0')
                if args[0]=='find':return state['target']+'.attempt-1.xml'
                if args[0]=='rm':events.append(('remove',args[-1]))
                return ''
            def read(*args,**kwargs):events.append(('read',args[-1]));return '<hierarchy candidate-count="0" acquisition-attempts="1"/>'
            device.shell=Mock(side_effect=shell);device.run=Mock(side_effect=read)
            with self.assertRaises(RuntimeError):device.dump(click_label='프로젝트 만들기')
            folder=Path(temp)/'diagnostics/hierarchy-dumps';record=json.loads(next(folder.glob('dump-*.json')).read_text())
            snapshot=record['acquisitionSnapshots'][0]
            self.assertTrue((Path(temp)/snapshot['xml']).exists());self.assertFalse(record['acknowledged'])
            remote=state['target']+'.attempt-1.xml'
            self.assertLess(events.index(('read',remote)),events.index(('remove',remote)))


class HostedEmulatorRadioTest(unittest.TestCase):
    environment = {
        'GITHUB_ACTIONS': 'true', 'RUNNER_ENVIRONMENT': 'github-hosted',
        'GITHUB_REPOSITORY': 'hebi10/travelframe', 'GITHUB_EVENT_NAME': 'workflow_dispatch',
        'GITHUB_WORKFLOW': 'Body Frame recapture verified existing APK', 'ANDROID_SERIAL': 'emulator-5554',
    }

    def test_console_requires_hosted_manual_approved_qemu_and_selected_serial(self):
        device = Mock(prefix=['adb'])
        device.shell.return_value = '1'
        device.run.side_effect = lambda *args, **kwargs: 'device' if args == ('get-state',) else 'OK\n'
        with patch.dict(qa.os.environ, self.environment, clear=True):
            self.assertEqual(qa.hosted_emulator_console(device, 'gsm', 'data', 'off'), 'OK\n')
            device.run.assert_any_call('-s', 'emulator-5554', 'emu', 'gsm', 'data', 'off', timeout=20)
        for changes in [{'RUNNER_ENVIRONMENT': 'self-hosted'}, {'GITHUB_EVENT_NAME': 'push'},
                        {'GITHUB_REPOSITORY': 'other/repo'}, {'GITHUB_WORKFLOW': 'other workflow'},
                        {'ANDROID_SERIAL': ''}, {'ANDROID_SERIAL': 'usb-device'}, {'ANDROID_SERIAL': 'emulator-5555'}]:
            device.reset_mock()
            with self.subTest(changes=changes), patch.dict(qa.os.environ, dict(self.environment, **changes), clear=True):
                with self.assertRaises(RuntimeError):
                    qa.hosted_emulator_console(device, 'gsm', 'data', 'off')
                device.run.assert_not_called()
        device.reset_mock()
        device.shell.return_value = '0'
        with patch.dict(qa.os.environ, self.environment, clear=True), self.assertRaisesRegex(RuntimeError, 'physical'):
            qa.hosted_emulator_console(device, 'gsm', 'data', 'off')
        device.run.assert_not_called()

    def test_console_rejects_ko_missing_ack_and_disconnected_transport(self):
        device = Mock(prefix=['adb'])
        device.shell.return_value = '1'
        for response in ['KO: no such command\n', 'OK\nKO: error\n', '']:
            device.run.side_effect = ['device', response]
            with self.subTest(response=response), patch.dict(qa.os.environ, self.environment, clear=True):
                with self.assertRaises(qa.EmulatorConsoleError) as caught:
                    qa.hosted_emulator_console(device, 'gsm', 'data', 'off')
                self.assertEqual(caught.exception.response, response)
        device.run.side_effect = ['offline']
        with patch.dict(qa.os.environ, self.environment, clear=True), self.assertRaises(qa.AdbTransportError):
            qa.hosted_emulator_console(device, 'gsm', 'data', 'off')

    def test_gsm_status_requires_one_unambiguous_data_state(self):
        with patch.object(qa, 'hosted_emulator_console', return_value='gsm data state: unregistered\nOK\n'):
            status = qa.hosted_emulator_gsm_status(Mock())
            self.assertEqual(status['dataState'], 'unregistered')
            self.assertTrue(status['dataStateUnambiguous'])
        for value in ['OK\n', 'gsm data state: home\ngsm data state: unregistered\nOK\n']:
            with patch.object(qa, 'hosted_emulator_console', return_value=value):
                status = qa.hosted_emulator_gsm_status(Mock())
                self.assertEqual(status['raw'], value)
                self.assertEqual(status['dataState'], 'unknown')
                self.assertFalse(status['dataStateUnambiguous'])

    def test_api26_wifi_root_is_limited_to_one_hosted_debug_emulator_command(self):
        replies = {('getprop', 'ro.kernel.qemu'): '1', ('getprop', 'ro.build.type'): 'userdebug',
                   ('getprop', 'ro.debuggable'): '1'}
        device = Mock(prefix=['adb'])
        device.shell.side_effect = lambda *args, **kwargs: replies.get(args, '')
        device.run.return_value = 'device'
        with patch.dict(qa.os.environ, self.environment, clear=True):
            qa.disable_wifi_for_android_qa(device, '26')
        device.shell.assert_any_call('su', '0', 'svc', 'wifi', 'disable', timeout=30)
        for key, value in [(('getprop', 'ro.kernel.qemu'), '0'), (('getprop', 'ro.build.type'), 'user'),
                           (('getprop', 'ro.debuggable'), '0')]:
            device.reset_mock()
            previous, replies[key] = replies[key], value
            with self.subTest(key=key), patch.dict(qa.os.environ, self.environment, clear=True), self.assertRaises(RuntimeError):
                qa.disable_wifi_for_android_qa(device, '26')
            self.assertFalse(any(item.args[:1] == ('su',) for item in device.shell.call_args_list))
            replies[key] = previous
        device.reset_mock()
        with patch.dict(qa.os.environ, {}, clear=True), self.assertRaises(RuntimeError):
            qa.disable_wifi_for_android_qa(device, '26')
        device.shell.assert_not_called()
        device.reset_mock()
        with patch.dict(qa.os.environ, {'GITHUB_WORKFLOW': 'Body Frame native device QA'}, clear=True):
            qa.disable_wifi_for_android_qa(device)
        device.shell.assert_called_once_with('svc', 'wifi', 'disable', timeout=30)

    def test_failed_api26_su_is_recorded_once_without_unprivileged_retry(self):
        device = Mock()
        def shell(*args, **kwargs):
            if args == ('getprop', 'ro.build.version.sdk'): return '26'
            if args == ('getprop', 'ro.build.type'): return 'userdebug'
            if args in [('getprop', 'ro.debuggable'), ('getprop', 'sys.boot_completed')]: return '1'
            if args[:2] == ('service', 'check'): return f'Service {args[2]}: found'
            if args == ('su', '0', 'svc', 'wifi', 'disable'): raise RuntimeError('su unavailable')
            return ''
        device.shell.side_effect = shell
        with tempfile.TemporaryDirectory() as tmp, patch.object(qa, 'hosted_emulator_serial', return_value='emulator-5554'), \
                patch.object(qa, 'hosted_emulator_gsm_status', return_value={'dataState': 'unknown'}):
            with self.assertRaisesRegex(RuntimeError, 'su unavailable'):
                qa.prepare_hosted_emulator_radios(device, Path(tmp), attempts=1)
            proof = json.loads((Path(tmp) / 'radio-preparation.json').read_text(encoding='utf-8'))
            self.assertIn('wifi-disable-failure', [event['stage'] for event in proof['events']])
            self.assertTrue((Path(tmp) / 'wifi-disable-failure-connectivityDump.txt').exists())
        self.assertEqual(sum(item.args == ('su', '0', 'svc', 'wifi', 'disable') for item in device.shell.call_args_list), 1)
        self.assertFalse(any(item.args == ('svc', 'wifi', 'disable') for item in device.shell.call_args_list))

    def test_airplane_mode_is_hosted_api35_only_and_does_not_claim_offline(self):
        device = Mock(prefix=['adb'])
        replies = {('getprop', 'ro.kernel.qemu'): '1', ('getprop', 'ro.build.version.sdk'): '35',
                   ('settings', 'get', 'global', 'airplane_mode_on'): '0\n',
                   ('cmd', 'connectivity', 'airplane-mode', 'enable'): '',
                   ('cmd', 'connectivity', 'airplane-mode'): 'enabled\n'}
        device.shell.side_effect = lambda *args, **kwargs: replies[args]
        device.run.return_value = 'device'
        with tempfile.TemporaryDirectory() as tmp, patch.dict(qa.os.environ, self.environment, clear=True):
            proof = qa.enable_hosted_emulator_airplane_mode(device, Path(tmp))
            self.assertEqual(proof['status'], 'COMMAND_CONFIRMED')
            self.assertFalse(proof['networkIsolationVerified'])
            self.assertTrue((Path(tmp) / 'airplane-mode-attempt.json').is_file())
        replies[('getprop', 'ro.build.version.sdk')] = '26'
        device.reset_mock()
        with tempfile.TemporaryDirectory() as tmp, patch.dict(qa.os.environ, self.environment, clear=True), self.assertRaises(RuntimeError):
            qa.enable_hosted_emulator_airplane_mode(device, Path(tmp))
        self.assertFalse(any(item.args[:2] == ('cmd', 'connectivity') for item in device.shell.call_args_list))
        replies[('getprop', 'ro.build.version.sdk')] = '35'
        replies[('cmd', 'connectivity', 'airplane-mode')] = 'disabled\n'
        with tempfile.TemporaryDirectory() as tmp, patch.dict(qa.os.environ, self.environment, clear=True):
            with self.assertRaisesRegex(RuntimeError, 'status was not confirmed'):
                qa.enable_hosted_emulator_airplane_mode(device, Path(tmp))
            proof = json.loads((Path(tmp) / 'airplane-mode-attempt.json').read_text(encoding='utf-8'))
            self.assertEqual(proof['status'], 'FAIL')
            self.assertFalse(proof['networkIsolationVerified'])
        device.reset_mock()
        with tempfile.TemporaryDirectory() as tmp, patch.dict(qa.os.environ, {}, clear=True), self.assertRaises(RuntimeError):
            qa.enable_hosted_emulator_airplane_mode(device, Path(tmp))
        device.shell.assert_not_called()

    def test_project_network_verification_needs_two_consecutive_gsm_and_network_reads(self):
        offline = {'verified': True}
        gsm = {'raw': 'gsm data state: unregistered\nOK\n', 'dataState': 'unregistered', 'dataStateUnambiguous': True}
        with patch.object(qa, 'inspect_project_capture_network', side_effect=[dict(offline), dict(offline)]), \
                patch.object(qa, 'hosted_emulator_gsm_status', return_value=gsm), \
                patch.object(qa.time, 'monotonic', side_effect=[0, 0, 1]), patch.object(qa.time, 'sleep'):
            proof = qa.wait_for_project_capture_network_off(Mock())
        self.assertTrue(proof['verified'])
        self.assertEqual(proof['networkStableObservations'], 2)
        with patch.object(qa, 'inspect_project_capture_network', side_effect=[dict(offline), {'verified': False}, dict(offline)]), \
                patch.object(qa, 'hosted_emulator_gsm_status', return_value=gsm), \
                patch.object(qa.time, 'monotonic', side_effect=[0, 0, 1, 2, 30]), patch.object(qa.time, 'sleep'):
            proof = qa.wait_for_project_capture_network_off(Mock())
        self.assertFalse(proof['verified'])


if __name__ == '__main__':
    unittest.main()
