#!/usr/bin/env python3
"""Read back only the expected published MP4 from the hosted Android 10 QA fixture."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shlex

from run_ui_r05_native_video import qa

COLLECTION = 'content://media/external/video/media'
COLUMNS = ('_id', '_display_name', 'relative_path', 'mime_type', 'is_pending', '_size', '_data')
MAX_SIZE = 16 * 1024 * 1024


def published_row(output, name, size):
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,160}\.mp4', name):
        raise ValueError('Invalid synthetic video name')
    row = re.fullmatch(r'Row: 0 ([^\r\n]+)', output.strip())
    if not row:
        raise ValueError('Expected one published Android 10 album row')
    fields = {}
    for item in row.group(1).split(', '):
        key, sep, value = item.partition('=')
        if not sep or key not in COLUMNS or key in fields:
            raise ValueError('Ambiguous album fields')
        fields[key] = value
    if (not re.fullmatch(r'[1-9][0-9]{0,18}', fields.get('_id', ''))
            or fields.get('_display_name') != name
            or fields.get('_size') != str(size)
            or fields.get('_data') != '/storage/emulated/0/DCIM/Body Frame/' + name
            or fields.get('relative_path') not in ('DCIM/Body Frame/', 'DCIM/Body Frame')
            or fields.get('mime_type') != 'video/mp4' or fields.get('is_pending') != '0'):
        raise ValueError('Album file is missing, pending, or in an unexpected location')
    return fields


def verify_copy(source, copy, record):
    digest = hashlib.sha256(source).hexdigest()
    if (not 32 <= len(source) <= MAX_SIZE or b'ftyp' not in source[:32]
            or len(source) != record.get('bytes') or digest != record.get('sha256') or source != copy):
        raise ValueError('Published Android 10 MP4 does not match the verified private video')
    return digest


def read_published_video(serial, fields, data, record):
    # ADB exec-out can interleave a provider exception with binary stdout.
    # Pin the path to the independently validated synthetic name on the primary volume.
    # Use the shell v2 protocol with no PTY for separate stdout/stderr and a remote exit code.
    path = '/storage/emulated/0/DCIM/Body Frame/' + fields['_display_name']
    if fields['_data'] != path or not re.fullmatch(r'[A-Za-z0-9_-]{1,160}\.mp4', fields['_display_name']):
        raise ValueError('Unexpected published path')
    prefix = ['adb', '-s', serial, 'shell', '-T']
    copy, errors, code = qa.capture_adb_output_limited(
        [*prefix, shlex.join(['cat', path])], len(data), 8192, 20)
    if code or errors.strip():
        raise RuntimeError(f'Cannot read the pinned album file (status {code}, {len(copy)} bytes)')
    digest = verify_copy(data, copy, record)
    # Diagnose Q's shell content client separately. Never accept conflicting media.
    uri = COLLECTION + '/' + fields['_id']
    media, err, code = qa.capture_adb_output_limited(
        [*prefix, shlex.join(['content', 'read', '--uri', uri])], len(data) + 8192, 8192, 20)
    diagnostic = dict(status=code, bytes=len(media), stderrBytes=len(err), exact=media == data)
    if media:
        verify_copy(data, media, record)
    for marker in (b'SecurityException', b'IllegalArgumentException', b'IOException', b'NullPointerException'):
        if marker in err or marker in media[:512]:
            diagnostic['exception'] = marker.decode()
    return digest, diagnostic


def verify(root):
    if os.environ.get('EXPECTED_ANDROID_SDK') != '29' or os.environ.get('BODY_FRAME_STORE_DEMO_FIXTURES') == '1':
        raise RuntimeError('Only the synthetic Android 10 QA run is supported')
    summary = json.loads((root / 'ui-r05-native-qa.json').read_text(encoding='utf-8'))
    source = os.environ['GITHUB_SHA']
    apk = os.environ['EXPECTED_APK_SHA256']
    if (not re.fullmatch('[0-9a-f]{40}', source) or not re.fullmatch('[0-9a-f]{64}', apk)
            or summary.get('sourceHead') != source or summary.get('apkSha256') != apk
            or summary.get('syntheticData') is not True or summary.get('emulatorOnly') is not True
            or summary.get('status') != 'pass' or summary.get('failed') != 0):
        raise RuntimeError('Video evidence does not match the selected synthetic QA run')
    folder = root / 'phone-412dp'
    record = json.loads((folder / 'video-native-export.json').read_text(encoding='utf-8'))
    video = record['video']
    if (record.get('status') != 'captured' or record.get('albumSaved') is not True
            or record['videoPathEvidence'].get('androidSdk') != 29 or video.get('projectId') != qa.PROJECT
            or video.get('photoIds') != [f'qa-demo-photo-{i}' for i in range(1, 4)]
            or not re.fullmatch(r'[A-Za-z0-9_-]{1,160}', video['id'])):
        raise RuntimeError('Unexpected project, video, or fixture')
    name = video['id'] + '.mp4'
    path = folder / 'native-video-smoke.mp4'
    if path.is_symlink() or not path.is_file() or not 32 <= path.stat().st_size <= MAX_SIZE:
        raise ValueError('Missing or oversized video')
    data = path.read_bytes()
    serial = qa.hosted_emulator_serial(qa.Device())
    device = qa.Device(serial)
    if device.shell('getprop', 'ro.build.version.sdk', timeout=10).strip() != '29':
        raise RuntimeError('Unexpected booted Android SDK')
    output = device.shell('content', 'query', '--uri', COLLECTION, '--projection', ':'.join(COLUMNS),
                          '--where', f"_display_name='{name}'", timeout=15)
    fields = published_row(output, name, len(data))
    digest, provider = read_published_video(serial, fields, data, record)
    return dict(status='PASS', androidSdk=29, sourceHead=source, apkSha256=apk, album=fields,
                bytes=len(data), sha256=digest, publishedBytesEqual=True, contentClient=provider)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    result = verify(args.root)
    args.output.write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(result))
