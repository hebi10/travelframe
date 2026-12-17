#!/usr/bin/env python3
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('trust',Path(__file__).with_name('verify-android-qa-apk.py'))
trust=importlib.util.module_from_spec(spec);spec.loader.exec_module(trust)

class TrustPathsTest(unittest.TestCase):
    def test_capture_and_server_changes_are_explicitly_allowed(self):
        for path in ['scripts/capture-android-qa.py','scripts/android-qa-apk-selection.json','.github/workflows/body-frame-device-recapture.yml','scripts/capture-stage13-android.py','scripts/test_capture_stage13_qa.py','scripts/run_ui_r05_native_video.py','scripts/verify-frame-journal-c7.py','scripts/test_verify_frame_journal_c7.py','scripts/verify_body_frame_os_qa.py','scripts/test_verify_body_frame_os_qa.py','.github/workflows/body-frame-os-qa.yml','functions/index.js','tests/backend-body-frame-capacity-delete.test.mjs','tests/firebase-rules-emulator-runner.mjs','.superpowers/sdd/report.md']:
            self.assertTrue(trust.capture_only(path),path)
        for path in ['scripts/verify_ui_r00_baseline.py', 'scripts/test_ui_r00_baseline.py']:
            self.assertTrue(trust.capture_only(path), path)
        for path in ['scripts/verify_ui_r00_baseline_modified.py', 'scripts/ui_r00_data_fixtures.py']:
            self.assertFalse(trust.capture_only(path), path)

    def test_every_compiled_client_and_build_input_change_requires_rebuild(self):
        for path in ['app/edit.tsx','components/photo.tsx','features/camera/CameraScreen.tsx','lib/body-frame-video.ts','plugins/native.js','assets/font.ttf','package-lock.json','package.json','app.json','scripts/apply-patches.mjs','scripts/prebuild-android-ci.mjs','scripts/capture-stage13-production.py','scripts/run_ui_r05_native_video_other.py','.github/workflows/release.yml','metro.config.js','android/build.gradle','app/tests/native.tsx','tests-not-client/file.js','unknown.txt']:
            self.assertFalse(trust.capture_only(path),path)

    def test_only_exact_new_qa_helper_paths_are_excluded_from_client_inputs(self):
        allowed = ['scripts/configure_android_qa_avd.py', 'scripts/test_configure_android_qa_avd.py',
                   'scripts/combine_os_qa_captures.py', 'scripts/test_combine_os_qa_captures.py',
                   'scripts/verify_android10_album.py', 'scripts/test_verify_android10_album.py',
                   'scripts/verify_ui_r05_video_qa.py', 'scripts/test_verify_ui_r05_video_qa.py']
        rejected = ['scripts/configure_android_qa_avd_extra.py', 'scripts/configure_android_qa_avd.py.bak',
                    'scripts/test_configure_android_qa_avd_extra.py', 'scripts/combine_os_qa_captures_prod.py',
                    'scripts/test_combine_os_qa_captures.py.old', 'scripts/nested/combine_os_qa_captures.py',
                    'scripts/verify_ui_r05_video_qa.py.bak', 'scripts/verify_ui_r05_video_qa_extra.py',
                    'scripts/test_verify_ui_r05_video_qa.py.old', 'scripts/test_verify_ui_r05_video_qa_other.py',
                    'scripts/nested/verify_ui_r05_video_qa.py',
                    'scripts/verify_android10_album.py.bak', 'scripts/test_verify_android10_album_new.py',
                    'modules/body-frame-album/android/build.gradle', 'modules/body-frame-album/package.json',
                    'lib/trip-clip-export.ts', '.github/workflows/android-10-album-qa.yml',
                    'scripts/unrelated_new_script.py', 'app/configure_android_qa_avd.py',
                    'app/combine_os_qa_captures.py', 'app/new-screen.tsx']
        for path in allowed:
            with self.subTest(path=path):
                self.assertTrue(trust.capture_only(path))
                before = f'100644 blob old\t{path}\0' + '100644 blob client\tapp/main.tsx\0'
                after = before.replace('blob old', 'blob updated')
                with patch.object(trust, 'git', side_effect=[before, after]):
                    self.assertEqual(trust.client_fingerprint('before'), trust.client_fingerprint('after'))
        for path in rejected:
            with self.subTest(path=path):
                self.assertFalse(trust.capture_only(path))
                before = f'100644 blob old\t{path}\0'
                after = before.replace('blob old', 'blob updated')
                with patch.object(trust, 'git', side_effect=[before, after]):
                    self.assertNotEqual(trust.client_fingerprint('before'), trust.client_fingerprint('after'))

    def test_client_fingerprint_ignores_server_but_detects_client_blob_changes(self):
        baseline='100644 blob aaa\tlib/video.ts\0'+'100644 blob bbb\tfunctions/index.js\0'
        server_change=baseline.replace('bbb','ccc')
        client_change=baseline.replace('aaa','ddd')
        with patch.object(trust,'git',side_effect=[baseline,server_change,client_change]):
            first=trust.client_fingerprint('a')
            self.assertEqual(first,trust.client_fingerprint('b'))
            self.assertNotEqual(first,trust.client_fingerprint('c'))

    def test_root_build_environment_and_run_defaults_are_compilation_inputs(self):
        workflow='name: QA\nenv:\n  BUILD_MODE: production\ndefaults:\n  run:\n    shell: bash\njobs:\n  build-apk:\n    steps: []\n  capture-devices:\n    steps: []\n'
        changed_env=workflow.replace('production','development')
        changed_defaults=workflow.replace('shell: bash','shell: sh')
        changed_capture=workflow.replace('  capture-devices:\n    steps: []','  capture-devices:\n    timeout-minutes: 50')
        with patch.object(trust,'git',side_effect=[workflow,changed_env,changed_defaults,changed_capture]):
            baseline=trust.build_context('a')
            self.assertNotEqual(baseline,trust.build_context('b'))
            self.assertNotEqual(baseline,trust.build_context('c'))
            self.assertEqual(baseline,trust.build_context('d'))

if __name__=='__main__':unittest.main()
