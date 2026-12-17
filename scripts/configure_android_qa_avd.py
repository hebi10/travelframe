#!/usr/bin/env python3
"""Configure one disposable hosted QA AVD before boot; verify pixels after boot."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import struct
import subprocess
import tempfile


PROFILES = {
    'mobile': (720, 1600, 320),
    'tablet': (1200, 1920, 240),
    'phone-360dp': (720, 1600, 320),
    'phone-412dp': (824, 1832, 320),
    'tablet-600dp': (900, 1600, 240),
    'tablet-750dp': (1200, 1920, 256),
}
ALLOWED_WORKFLOWS = {'Body Frame recapture verified existing APK', 'Body Frame exact-main Android OS QA'}
AVD_NAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}\Z')
CONFIG_LINE = re.compile(rb'^[ \t]*([^= \t\r\n]+)[ \t]*=')


def validate_host_context(environ):
    if (environ.get('GITHUB_ACTIONS') != 'true' or environ.get('RUNNER_ENVIRONMENT') != 'github-hosted'
            or environ.get('GITHUB_REPOSITORY') != 'hebi10/travelframe'
            or environ.get('GITHUB_EVENT_NAME') != 'workflow_dispatch'
            or environ.get('GITHUB_WORKFLOW') not in ALLOWED_WORKFLOWS):
        raise RuntimeError('AVD configuration requires an approved GitHub-hosted manual QA workflow')


def avd_config_path(avd_home, avd_name):
    if not isinstance(avd_name, str) or not AVD_NAME.fullmatch(avd_name):
        raise ValueError('Invalid AVD name')
    if not isinstance(avd_home, str) or not avd_home:
        raise ValueError('ANDROID_AVD_HOME must be an existing absolute directory')
    root = Path(avd_home)
    if not root.is_absolute() or not root.is_dir():
        raise ValueError('ANDROID_AVD_HOME must be an existing absolute directory')
    root = root.resolve(strict=True)
    directory = root / (avd_name + '.avd')
    path = directory / 'config.ini'
    if directory.is_symlink() or not directory.is_dir() or directory.resolve(strict=True).parent != root:
        raise ValueError('AVD directory must be a real direct child of ANDROID_AVD_HOME')
    if path.is_symlink() or not path.is_file() or path.resolve(strict=True).parent != directory:
        raise ValueError('AVD config.ini must be an existing regular file in the selected AVD')
    return path


def configure_ini(raw, profile):
    if profile not in PROFILES:
        raise ValueError('Unknown Android QA display profile')
    if not isinstance(raw, bytes) or len(raw) > 1024 * 1024 or b'\x00' in raw:
        raise ValueError('Invalid AVD config.ini')
    raw.decode('utf-8')
    width, height, density = PROFILES[profile]
    skin = f'{width}x{height}'.encode('ascii')
    settings = {
        b'hw.lcd.width': str(width).encode('ascii'),
        b'hw.lcd.height': str(height).encode('ascii'),
        b'hw.lcd.density': str(density).encode('ascii'),
        b'skin.name': skin,
        b'skin.path': skin,
    }
    newline = b'\r\n' if b'\r\n' in raw else b'\n'
    parts = []
    seen = set()
    for line in raw.splitlines(keepends=True):
        match = CONFIG_LINE.match(line)
        key = match.group(1) if match else None
        if key not in settings:
            parts.append(line)
            continue
        if key in seen:
            continue
        seen.add(key)
        ending = b'\r\n' if line.endswith(b'\r\n') else b'\n' if line.endswith(b'\n') else b''
        parts.append(key + b'=' + settings[key] + ending)
    missing = [key for key in settings if key not in seen]
    if missing and parts and not parts[-1].endswith((b'\n', b'\r')):
        parts.append(newline)
    parts.extend(key + b'=' + settings[key] + newline for key in missing)
    return b''.join(parts)


def configure_api37_target(path, raw_config):
    """Older avdmanager writes android-0 for a minor-versioned 37.0 image."""
    images = re.findall(rb'(?m)^image\.sysdir\.1[ \t]*=[ \t]*(\S+)[ \t]*\r?$', raw_config)
    if len(images) != 1 or images[0].removesuffix(b'/') != b'system-images/android-37.0/google_apis/x86_64':
        raise ValueError('Expected exactly the Android 37.0 Google APIs x86_64 system image')
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 65536:
        raise ValueError('Missing or invalid API 37 root AVD descriptor')
    original = path.read_bytes()
    targets = [line for line in original.splitlines() if re.match(rb'^\s*target\s*=', line)]
    if targets not in ([b'target=android-0'], [b'target=android-37.0']):
        raise ValueError('Unexpected or ambiguous API 37 AVD target')
    if targets[0] == b'target=android-0':
        updated = re.sub(rb'(?m)^target=android-0(?=\r?$)', b'target=android-37.0', original)
        replace_config(path, updated)
    if b'target=android-37.0' not in path.read_bytes().splitlines():
        raise ValueError('API 37 target could not be verified')
    return {'originalTarget': targets[0].decode(), 'configuredTarget': 'target=android-37.0'}


def replace_config(path, content):
    # The disposable AVD has not booted. Preserve permissions and unrelated keys.
    mode = stat.S_IMODE(path.stat().st_mode)
    descriptor, temporary = tempfile.mkstemp(prefix='.config.ini.qa-', dir=str(path.parent))
    with os.fdopen(descriptor, 'wb') as handle:
        handle.write(content)
        handle.flush()
        os.fchmod(handle.fileno(), mode)
    os.replace(temporary, path)


def configure_avd(profile, avd_name, environ=None):
    environ = os.environ if environ is None else environ
    validate_host_context(environ)
    if profile not in PROFILES:
        raise ValueError('Unknown Android QA display profile')
    path = avd_config_path(environ.get('ANDROID_AVD_HOME'), avd_name)
    before = path.read_bytes()
    after = configure_ini(before, profile)
    target = {}
    if environ.get('EXPECTED_ANDROID_SDK') == '37':
        target = configure_api37_target(path.parent.parent / (avd_name + '.ini'), before)
    if after != before:
        replace_config(path, after)
    width, height, density = PROFILES[profile]
    return {'profile': profile, 'avdName': avd_name, **target,
            'configuredPixels': [width, height], 'configuredDensityDpi': density,
            'configSha256': hashlib.sha256(after).hexdigest(),
            'scope': 'AVD configuration only; actual booted device and PNG/XML evidence must be verified separately'}


def parse_display_property(raw, label):
    if label not in ('size', 'density') or not isinstance(raw, str):
        raise ValueError('Android display readback is missing')
    found = {}
    pattern = (r'(Physical|Override) size:[ \t]*(\d+)x(\d+)' if label == 'size' else
               r'(Physical|Override) density:[ \t]*(\d+)')
    for line in raw.splitlines():
        if not line.strip():
            continue
        match = re.fullmatch(pattern, line.strip())
        if not match or match.group(1) in found:
            raise ValueError(f'Android {label} readback is malformed or contradictory')
        numbers = tuple(int(value) for value in match.groups()[1:])
        if any(value <= 0 for value in numbers):
            raise ValueError(f'Android {label} readback must be positive')
        found[match.group(1)] = numbers if label == 'size' else numbers[0]
    if 'Physical' not in found:
        raise ValueError(f'Physical Android {label} is missing')
    return found


def verify_device(profile, environ=None, runner=None):
    """Verify a unique hosted emulator's actual physical size, density and raw PNG."""
    environ = os.environ if environ is None else environ
    runner = subprocess.run if runner is None else runner
    validate_host_context(environ)
    if profile not in PROFILES:
        raise ValueError('Unknown Android QA display profile')
    serial = environ.get('ANDROID_SERIAL', '')
    match = re.fullmatch(r'emulator-(\d+)', serial)
    if not match or not (5554 <= int(match.group(1)) <= 5682) or int(match.group(1)) % 2:
        raise ValueError('An explicit Android emulator serial is required')

    def run(*args):
        result = runner(['adb', *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                        check=True, timeout=30)
        return result.stdout

    listing = run('devices', '-l').decode('utf-8')
    lines = [line.strip() for line in listing.splitlines() if line.strip()]
    if (len(lines) != 2 or lines[0] != 'List of devices attached' or
            re.fullmatch(re.escape(serial) + r'[ \t]+device(?:[ \t]+.*)?', lines[1]) is None):
        raise RuntimeError('Exactly one connected adb device matching the selected emulator is required')
    prefix = ('-s', serial, 'shell')
    qemu = run(*prefix, 'getprop', 'ro.kernel.qemu').decode('utf-8').strip()
    if qemu != '1':
        raise RuntimeError('Display verification refuses a physical Android device')
    sdk_raw = run(*prefix, 'getprop', 'ro.build.version.sdk').decode('utf-8').strip()
    if not sdk_raw.isdecimal() or int(sdk_raw) < 26:
        raise RuntimeError('Actual Android SDK is missing or unsupported')
    if environ.get('EXPECTED_ANDROID_SDK') and sdk_raw != environ['EXPECTED_ANDROID_SDK']:
        raise RuntimeError('Actual Android SDK does not match the expected OS')
    size_raw = run(*prefix, 'wm', 'size').decode('utf-8')
    density_raw = run(*prefix, 'wm', 'density').decode('utf-8')
    sizes = parse_display_property(size_raw, 'size')
    densities = parse_display_property(density_raw, 'density')
    width, height, density = PROFILES[profile]
    if sizes['Physical'] != (width, height) or sizes.get('Override', (width, height)) != (width, height):
        raise RuntimeError(f'Android size mismatch: expected {(width, height)}, observed {sizes}')
    if densities['Physical'] != density or densities.get('Override', density) != density:
        raise RuntimeError(f'Android density mismatch: expected {density}, observed {densities}')
    image = run('-s', serial, 'exec-out', 'screencap', '-p')
    if (len(image) < 33 or image[:8] != b'\x89PNG\r\n\x1a\n' or
            struct.unpack('>I', image[8:12])[0] != 13 or image[12:16] != b'IHDR'):
        raise RuntimeError('Original screencap does not contain a valid PNG IHDR')
    pixels = struct.unpack('>II', image[16:24])
    if pixels != (width, height):
        raise RuntimeError(f'Original screencap mismatch: expected {(width, height)}, observed {pixels}')
    return {'status': 'PASS', 'profile': profile, 'serial': serial, 'androidSdk': int(sdk_raw),
            'qemu': True, 'deviceCount': 1, 'wmSizeRaw': size_raw, 'wmDensityRaw': density_raw,
            'physicalPixels': list(sizes['Physical']), 'effectivePixels': list(sizes.get('Override', sizes['Physical'])),
            'physicalDensityDpi': densities['Physical'], 'effectiveDensityDpi': densities.get('Override', densities['Physical']),
            'originalScreencap': {'width': pixels[0], 'height': pixels[1], 'bytes': len(image),
                                  'sha256': hashlib.sha256(image).hexdigest()},
            'scope': 'Pre-app device geometry and PNG IHDR only; screen captures and XML require separate verification'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--profile', required=True, choices=sorted(PROFILES))
    parser.add_argument('--avd-name')
    parser.add_argument('--verify-device', action='store_true')
    args = parser.parse_args()
    try:
        if args.verify_device:
            if args.avd_name is not None:
                raise ValueError('--avd-name is not used with --verify-device')
            result = verify_device(args.profile)
        else:
            if args.avd_name is None:
                raise ValueError('--avd-name is required when configuring an AVD')
            result = configure_avd(args.profile, args.avd_name)
        print(json.dumps(result, ensure_ascii=False))
    except (OSError, ValueError, RuntimeError, UnicodeError, subprocess.SubprocessError) as error:
        parser.exit(1, f'AVD configuration rejected: {error}\n')


if __name__ == '__main__':
    main()
