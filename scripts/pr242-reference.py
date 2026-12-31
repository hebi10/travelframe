"""Targeted QA on an isolated API 27 emulator with synthetic images only."""
import json
import re
import runpy
import time
import xml.etree.ElementTree as ET
from pathlib import Path

stage = runpy.run_path('scripts/capture-stage13-android.py')
qa = stage['qa']
device = qa.Device()
root = Path('artifacts/checks')
apk = Path('artifacts/apk/app-qaRelease.apk')
if device.shell('getprop', 'ro.kernel.qemu').strip() != '1' or device.shell('getprop', 'ro.build.version.sdk').strip() != '27':
    raise RuntimeError('Expected an API 27 emulator')
device.run('install', '-r', '-g', apk.resolve())
qa.prepare_native_hierarchy(device, root)
qa.disable_wifi_for_android_qa(device)
device.shell('svc', 'data', 'disable')
device.shell('input', 'keyevent', 'KEYCODE_WAKEUP')
device.shell('wm', 'dismiss-keyguard')
qa.wait_for_visual_profile(device, '720x1600', 320)
device.seed(True, 'medium', theme_mode='light')


def read_slider(name):
    xml = device.ready(['기준 사진 조정', '투명도, ', '확인'])
    (root / (name + '.xml')).write_text(xml)
    (root / (name + '.png')).write_bytes(device.run('exec-out', 'screencap', '-p', binary=True))
    sliders = [node for node in ET.fromstring(xml).iter('node')
               if node.get('class') == 'android.widget.SeekBar'
               and node.get('enabled') == 'true' and node.get('visible-to-user') != 'false'
               and node.get('content-desc', '').startswith('투명도, ')]
    if len(sliders) != 1:
        raise RuntimeError('Expected one visible opacity slider')
    return int(re.fullmatch(r'투명도, (\d+)%', sliders[0].get('content-desc'))[1]), list(map(int, re.findall(r'\d+', sliders[0].get('bounds'))))


device.open('camera')
stage['open_camera_reference_setup'](device)
before, (x1, y1, x2, y2) = read_slider('before')
if before != 40:
    raise RuntimeError('Unexpected default opacity')
x = x1 + (x2 - x1) * 4 // 10
y = (y1 + y2) // 2
device.shell('input', 'swipe', x, y, x1 + (x2 - x1) * 7 // 10, y, 550)
time.sleep(.6)
changed, _ = read_slider('changed')
if not before < changed <= 100:
    raise RuntimeError('Slider did not increase opacity')
device.tap('기준 사진 위치 및 투명도 설정 완료')
device.ready([f'기준 사진 투명도 {changed}퍼센트'])
deadline = time.monotonic() + 8
while time.monotonic() < deadline:
    settings = json.loads(device.storage()['travel-frame.settings.v1'])
    if settings.get('overlayOpacity') == changed / 100:
        break
    time.sleep(.25)
else:
    raise RuntimeError('Changed opacity was not persisted')
device.open('camera')
stage['open_camera_reference_setup'](device)
reopened, _ = read_slider('reopened')
if reopened != changed:
    raise RuntimeError('Opacity changed after reopening')
print(json.dumps({'api': 27, 'before': before, 'edited': changed, 'reopened': reopened}))
