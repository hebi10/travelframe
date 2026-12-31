#!/usr/bin/env python3
"""Native APK screenshots on a disposable emulator, with local-only guest fixtures.

Never run against a physical device or an existing user's installation. This
script verifies qemu, then replaces only this package's emulator RKStorage DB.
No app QA route, production credentials, login, purchase or cloud call is used.
"""
import argparse
from datetime import datetime, timezone
import hashlib
from functools import lru_cache
import os
import select
import json
from pathlib import Path
import re
import shlex
import shutil
import sqlite3
import struct
import subprocess
import tempfile
import time
import uuid
import zipfile
from urllib.parse import urlencode
import xml.etree.ElementTree as ET

PACKAGE = 'com.haebi.photoguide'
PROJECT = 'qa-demo-project'
PHOTO = 'qa-demo-photo-1'
PROJECT_B = 'qa-demo-project-b'
PROJECT_A_NAME = 'QA 데모 · 몸의 변화'
PROJECT_B_NAME = 'QA 촬영 대상 B'
GUEST_VIDEO_SIZE = (720, 960)
SAME_FD_VIDEO_SDKS = (26, 27, 28)
SAME_FD_VIDEO_MAX_BYTES = 16 * 1024 * 1024
ROOT = Path(__file__).resolve().parents[1]
PROFILES = [('mobile', '720x1600', 320), ('tablet', '1200x1920', 240)]
DESIGN_PROFILES = [
    ('phone-360dp', '720x1600', 320),
    ('phone-412dp', '824x1832', 320),
    ('tablet-600dp', '900x1600', 240),
    ('tablet-750dp', '1200x1920', 256),
]
DESIGN_VARIANTS = [
    ('dark-100', 'dark', 'medium', 1.0),
    ('light-130', 'light', 'large', 1.3),
    ('dark-150', 'dark', 'large', 1.5),
    ('light-150', 'light', 'large', 1.5),
]



MARKER_LEVELS = {1: 40, 2: 120, 3: 210}
DIGITS = {1: ['00100','01100','00100','00100','00100','00100','01110'],
          2: ['01110','10001','00001','00010','00100','01000','11111'],
          3: ['11110','00001','00001','01110','00001','00001','11110']}


def pattern_rgb(index, width=720, height=960):
    """Deterministic PPM pixels: broad measurable gray field plus a large1/2/3."""
    level = MARKER_LEVELS[index]
    pixels = bytearray([level]) * (width*height*3)
    ink = 245 if level < 150 else 15
    def rectangle(x1, y1, x2, y2):
        row = bytes([ink]) * ((x2-x1)*3)
        for y in range(y1, y2):
            offset = (y*width+x1)*3
            pixels[offset:offset+len(row)] = row
    scale = max(1, min(width//9, height//11))
    left, top = (width-5*scale)//2, (height-7*scale)//2
    for y, row in enumerate(DIGITS[index]):
        for x, value in enumerate(row):
            if value == '1': rectangle(left+x*scale, top+y*scale, left+(x+1)*scale, top+(y+1)*scale)
    return bytes(pixels)


@lru_cache(maxsize=6)
def fixture_jpeg(index, preview=False):
    if os.environ.get('BODY_FRAME_STORE_DEMO_FIXTURES') == '1':
        media = {
            1: ('demo-01.jpg', '49d0f8d95510b9b0eeef517001f8c52e19c2b1600484d035ecc85e5352ff3bcb'),
            2: ('demo-02.jpg', '5cdf2cc2a8868c3d4794fbc29ddd49248a202aef9a3b05d61e7cc8124e2a923a'),
            3: ('demo-03.jpg', '933cb741e05caa1fe97f48e6395a8e7a1488a40af387a02e3a5965fac4e3446c'),
        }
        file_name, digest = media[index]
        source = ROOT / 'assets' / 'store-demo' / file_name
        raw = source.read_bytes()
        if len(raw) > 500_000 or not raw.startswith(bytes.fromhex('ffd8')) or not raw.endswith(bytes.fromhex('ffd9')):
            raise ValueError('STORE-03-B media must be a small approved JPEG')
        if hashlib.sha256(raw).hexdigest() != digest:
            raise ValueError('STORE-03-B media hash mismatch')
        if not preview:
            return raw
        return subprocess.run(
            ['ffmpeg', '-v', 'error', '-i', 'pipe:0', '-vf', 'scale=360:480:flags=lanczos',
             '-frames:v', '1', '-q:v', '2', '-f', 'mjpeg', 'pipe:1'],
            input=raw, capture_output=True, check=True, timeout=30
        ).stdout
    width, height = (360,480) if preview else (720,960)
    ppm = f'P6\n{width} {height}\n255\n'.encode()+pattern_rgb(index,width,height)
    return subprocess.run(['ffmpeg','-v','error','-f','image2pipe','-vcodec','ppm','-i','pipe:0',
        '-frames:v','1','-threads','1','-q:v','2','-f','mjpeg','pipe:1'], input=ppm,
        capture_output=True, check=True, timeout=30).stdout


def validate_marker_pixels(pixels, width, height, index):
    if len(pixels) != width*height*3: raise ValueError('Decoded RGB frame has an invalid size')
    samples = []
    for nx, ny in [(0.12,0.12),(0.88,0.12),(0.12,0.88),(0.88,0.88)]:
        x,y = int(width*nx),int(height*ny)
        offset=(y*width+x)*3
        channels=list(pixels[offset:offset+3])
        if max(channels)-min(channels)>15: raise ValueError('Native frame marker is not the expected monochrome field')
        samples.append(sum(channels)/3)
    expected=MARKER_LEVELS[index]
    if any(abs(value-expected)>18 for value in samples):
        raise ValueError(f'Blank, stale or wrong photo pixels: photo{index} expected{expected}, got{samples}')
    return dict(photo=index, expectedLuminance=expected, measuredLuminance=samples)


def inspect_native_frames(path, directory):
    evidence=[]
    for index, frame in enumerate([0,3,6],1):
        data=subprocess.run(['ffmpeg','-v','error','-i',str(path),'-vf',f'select=eq(n\\,{frame})',
            '-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','pipe:1'],capture_output=True,check=True,timeout=30).stdout
        item=validate_marker_pixels(data, *GUEST_VIDEO_SIZE, index)
        item['frame']=frame
        evidence.append(item)
        subprocess.run(['ffmpeg','-v','error','-y','-i',str(path),'-vf',f'select=eq(n\\,{frame})',
            '-frames:v','1',str(directory/f'native-video-photo-{index}-frame-{frame}.png')],capture_output=True,check=True,timeout=30)
    return evidence


def fixture_values(app_dir, populated=True, font_size='medium', theme_mode='dark', intro_seen=True,
                   multi_project=False):
    """Mirror the versioned schemas in lib/*-library.ts; all values are synthetic."""
    if multi_project and not populated:
        raise ValueError('Multi-project capture requires the populated synthetic fixture')
    photos = []
    measurements = []
    dates = ['2026-10-01T09:00:00.000Z', '2026-10-15T09:00:00.000Z', '2026-11-01T09:00:00.000Z']
    for index, date in enumerate(dates, 1):
        photo_id = f'qa-demo-photo-{index}'
        uri = f'file://{app_dir}/files/photos/{PROJECT}/photo-{photo_id}.jpg'
        preview = f'file://{app_dir}/files/photo-previews/{PROJECT}/photo-{photo_id}.jpg'
        photos.append(dict(id=photo_id, uri=uri, previewUri=preview, createdAt=date,
                           width=720, height=960, ratioLabel='Original', kind='original',
                           edited=False, addedToVideo=False, projectId=PROJECT,
                           sequence=index, localFileStatus='available'))
        measurements.append(dict(id=f'qa-demo-measurement-{index}', projectId=PROJECT,
                                 photoId=photo_id, sequence=index, recordedAt=date,
                                 weightKg=72-index*0.5, bodyFatPercent=21-index*0.3,
                                 skeletalMuscleKg=30, waistCm=84-index,
                                 note='QA synthetic sample', source='manual'))
    project = dict(id=PROJECT, name=PROJECT_A_NAME, createdAt=dates[0], updatedAt=dates[-1],
                   targetPhotoCount=100, referenceMode='first', coverPhotoId=photos[-1]['id'], archived=False)
    values = {
        'body-frame.projects.v1': [project] if populated else [],
        'travel-frame.photos.v1': photos if populated else [],
        'body-frame.measurements.v1': measurements if populated else [],
        'body-frame.measurement-settings.v1': {PROJECT: dict(enabled=True,
            fields=dict(weight=True, bodyFat=True, skeletalMuscle=True, waist=True),
            primaryMetric='weight', promptAfterCapture=False)} if populated else {},
        'travel-frame.videos.v1': [],
        'travel-frame.guide-progress.v1': dict(seenGuideVersion=4, seenIntro=intro_seen,
            seenTabs={tab: True for tab in ['camera', 'studio', 'tripClip', 'account', 'settings']}),
        'travel-frame.settings.v1': dict(storageMode='local_only', cloudBackupEnabled=False,
            themeMode=theme_mode, cameraFacing='back', referencePhotoVisible=True, fontSize=font_size),
    }
    if multi_project:
        # Two existing guest projects model a preserved library after a plan change.
        # They are seeded for selection QA; this does not test project creation limits.
        values['body-frame.projects.v1'].append(dict(
            id=PROJECT_B, name=PROJECT_B_NAME, createdAt=dates[0], updatedAt=dates[1],
            targetPhotoCount=100, referenceMode='first', archived=False))
        values['body-frame.measurement-settings.v1'][PROJECT_B] = dict(
            enabled=False, fields=dict(weight=True, bodyFat=True, skeletalMuscle=True, waist=True),
            primaryMetric='weight', promptAfterCapture=False)
        # The normal default also writes to the Android gallery; keep this fixture app-only.
        values['travel-frame.settings.v1']['cameraSaveScope'] = 'app'
    encoded = {key: json.dumps(value, ensure_ascii=False) for key, value in values.items()}
    encoded['body-frame.stage-2-migration.v1'] = 'completed'
    if populated:
        encoded['body-frame.last-active-project-id.v1'] = PROJECT
    return encoded


def write_storage(path, values):
    with sqlite3.connect(path) as db:
        db.execute('CREATE TABLE catalystLocalStorage (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
        db.executemany('INSERT INTO catalystLocalStorage (key,value) VALUES (?,?)', values.items())
        db.execute('PRAGMA user_version=1')


def ui_strings(xml):
    root = ET.fromstring(xml)
    return [value for node in root.iter('node') for key in ('text', 'content-desc')
            if (value := node.get(key, ''))]


class ControlOutsideViewport(RuntimeError):
    def __init__(self,label,direction):
        super().__init__(f'Actionable control is outside the usable viewport: {label}')
        self.direction=direction


def target_bounds(xml, label, match='exact', viewport=None):
    """Select an actual enabled action. Headings never substitute for controls."""
    if match not in {'exact','summary'}: raise ValueError('Unsupported explicit selector match mode')
    root=ET.fromstring(xml)
    parents={child:parent for parent in root.iter() for child in parent}
    candidates=[]
    for node in root.iter('node'):
        values=[node.get('text',''),node.get('content-desc','')]
        if any(value==label or (match=='summary' and value.startswith(label+', ')) for value in values):
            candidates.append(node)
    outside=None
    for node in candidates:
        ancestor=node
        disabled=False
        while ancestor.tag=='node':
            if ancestor.get('enabled')=='false': disabled=True;break
            if ancestor.get('clickable')=='true':break
            ancestor=parents.get(ancestor,root)
            if ancestor is root:break
        if disabled or ancestor.tag!='node' or ancestor.get('clickable')!='true' or ancestor.get('enabled')!='true':continue
        bounds=re.fullmatch(r'\[(\d+),(\d+)\]\[(\d+),(\d+)\]',ancestor.get('bounds',''))
        if not bounds:continue
        x1,y1,x2,y2=map(int,bounds.groups())
        if x2<=x1 or y2<=y1:continue
        if viewport:
            left,top,right,bottom=viewport
            if not (left<=x1<x2<=right and top<=y1<y2<=bottom):
                outside=ControlOutsideViewport(label,'up' if y1<top else 'down');continue
        return ((x1+x2)//2,(y1+y2)//2)
    if outside:raise outside
    raise RuntimeError(f'Exact enabled clickable control not found: {label}')



def usable_viewport(width,height,density,window_state):
    # Actual InsetsState is authoritative; gesture-navigation fallback matches
    # this Pixel2 API35 runner when a system build omits dumpable inset sources.
    top=round(24*density/160);bottom=height-round(24*density/160)
    status_edges=[];nav_edges=[]
    for line in window_state.splitlines():
        if re.search(r'(?:mVisible|visible)=false',line):continue
        kind='status' if re.search(r'(?:mType|type)=statusBars',line) else 'nav' if re.search(r'(?:mType|type)=navigationBars',line) else None
        # Android 12L reports an actual 16dp navigation bar as ITYPE_NAVIGATION_BAR.
        # Only the visible, full-width system bar determines the usable edge.
        legacy=re.match(r'^\s*InsetsSource type=(ITYPE_STATUS_BAR|ITYPE_NAVIGATION_BAR|TYPE_TOP_BAR|TYPE_SIDE_BAR_1)\s',line)
        if legacy and re.search(r'\svisible=true(?:\s|$)',line):
            kind='status' if legacy[1] in ('ITYPE_STATUS_BAR','TYPE_TOP_BAR') else 'nav'
        if not kind:continue
        match=re.search(r'(?:mFrame|frame)=\[(\d+),(\d+)\]\[(\d+),(\d+)\]',line)
        if not match:continue
        x1,y1,x2,y2=map(int,match.groups())
        if x1!=0 or x2!=width:continue
        if kind=='status' and y1==0 and 0<y2<height/4:status_edges.append(y2)
        if kind=='nav' and y2==height and height*.75<y1<height:nav_edges.append(y1)
    if status_edges:top=max(status_edges)
    if nav_edges:bottom=min(nav_edges)
    return (0,top,width,bottom)


def option_sheet_evidence(xml,viewport,require_scroll=True):
    root=ET.fromstring(xml);buttons={}
    for label in ['취소','적용']:
        target_bounds(xml,label,viewport=viewport)
        for node in root.iter('node'):
            if node.get('clickable')=='true' and node.get('enabled')=='true' and label in (node.get('text'),node.get('content-desc')):
                values=list(map(int,re.findall(r'\d+',node.get('bounds',''))))
                if len(values)==4 and viewport[0]<=values[0]<values[2]<=viewport[2] and viewport[1]<=values[1]<values[3]<=viewport[3]:
                    buttons[label]=values;break
        if label not in buttons:raise RuntimeError(f'Option footer lacks full positive visible bounds: {label}')
    scroll=any('ScrollView' in node.get('class','') or 'RecyclerView' in node.get('class','') for node in root.iter('node'))
    if require_scroll and not scroll:raise RuntimeError('Option content lacks its bounded native scroll container')
    return dict(footerFullyVisible=True,footerBounds=buttons,usableViewport=viewport,scrollContainerPresent=scroll)


def camera_header_evidence(xml):
    progress=hint=None
    for node in ET.fromstring(xml).iter('node'):
        text=node.get('text','');bounds=list(map(int,re.findall(r'\d+',node.get('bounds',''))))
        if len(bounds)!=4:continue
        if re.search(r'\d+\s*/\s*\d+\s*·.*초',text):progress=bounds
        if re.fullmatch(r'프로젝트\s+\d+번째 사진',text):hint=bounds
    if not progress or not hint:raise RuntimeError('Camera project progress/hint bounds are unavailable')
    if hint[1]<progress[3]:raise RuntimeError(f'Camera hint overlaps project progress: {progress}, {hint}')
    return dict(disjoint=True,progressBounds=progress,hintBounds=hint)


def fresh_muxer_evidence(logs,app_pid,marker):
    """Accept fresh ordered events, even when a mounted recorder reuses its ID."""
    active=False;encoder=False;ready={};muxers={};settled=set()
    line_pattern=re.compile(r'^\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+\s+(\d+)\s+\d+\s+[VDIWEF]\s+([^:]+):\s*(.*)$')
    for line in logs.splitlines():
        match=line_pattern.match(line)
        if not match:continue
        pid,tag,message=match.groups();tag=tag.strip()
        if tag=='BodyFrameQA' and message==marker:
            active=True;encoder=False;ready={};muxers={};settled=set();continue
        if not active or int(pid)!=int(app_pid):continue
        if re.search(r'(?:CCodec|ACodec|MediaCodec)',tag) and re.search(r'encoder',message,re.I):encoder=True
        begin=re.search(r'Session (vr_[A-Za-z0-9_-]+) ready',message)
        if tag=='ViewRecorder' and begin and encoder:ready[begin[1]]=line
        output=re.search(r'Muxer started for session (vr_[A-Za-z0-9_-]+)',message)
        if tag=='ViewRecorder' and output and output[1] in ready:muxers[output[1]]=line
        finish=re.search(r'(?:Finishing session |Session )(vr_[A-Za-z0-9_-]+)(?:.*(?:frames|cancelled|complete|failed))',message)
        if tag=='ViewRecorder' and finish:settled.add(finish[1])
    for session,line in muxers.items():
        if session not in settled:return dict(session=session,readyLine=ready[session],muxerLine=line,marker=marker,appPid=int(app_pid))
    return None



def build_native_hierarchy(output,android_sdk=None):
    """Build only the disposable shell QA driver, never the application APK."""
    source=ROOT/'tests/android-qa/BodyFrameQaHierarchy.java'
    sdk=Path(android_sdk or os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT') or '')
    preferred=sdk/'platforms/android-35/android.jar'
    jars=[path for path in (sdk/'platforms').glob('android-*/android.jar') if re.fullmatch(r'android-\d+',path.parent.name)]
    if not preferred.exists() and not jars:raise RuntimeError('Native QA hierarchy requires SDK35 or an installed numeric Android platform')
    android_jar=preferred if preferred.exists() else max(jars,key=lambda path:int(path.parent.name.split('-')[1]))
    dexers=[path for path in (sdk/'build-tools').glob('*/d8') if re.fullmatch(r'\d+(?:\.\d+)*',path.parent.name)]
    if not dexers:raise RuntimeError('Native QA hierarchy requires an installed stable Android build-tools D8')
    d8=max(dexers,key=lambda path:tuple(map(int,path.parent.name.split('.'))))
    classes=output/'classes';dex=output/'dex';classes.mkdir(parents=True,exist_ok=True);dex.mkdir(exist_ok=True)
    log=[]
    commands=[['javac','-source','8','-target','8','-encoding','UTF-8','-cp',str(android_jar),'-d',str(classes),str(source)]]
    try:
        for command in commands:
            run=subprocess.run(command,capture_output=True,text=True,timeout=60)
            log.extend(['$ '+shlex.join(command),run.stdout,run.stderr])
            if run.returncode:raise RuntimeError('Native hierarchy javac failed: '+run.stderr[-3000:])
        command=[str(d8),'--min-api','26','--lib',str(android_jar),'--output',str(dex),*[str(path) for path in classes.rglob('*.class')]]
        run=subprocess.run(command,capture_output=True,text=True,timeout=60);log.extend(['$ '+shlex.join(command),run.stdout,run.stderr])
        if run.returncode:raise RuntimeError('Native hierarchy D8 failed: '+run.stderr[-3000:])
        jar=output/'body-frame-qa-hierarchy.jar'
        with zipfile.ZipFile(jar,'w',compression=zipfile.ZIP_STORED) as archive:
            for path in dex.glob('*.dex'):archive.write(path,path.name)
        metadata=dict(backend='native-no-idle',source=str(source.relative_to(ROOT)),sourceSha256=hashlib.sha256(source.read_bytes()).hexdigest(),
                      jarSha256=hashlib.sha256(jar.read_bytes()).hexdigest(),androidPlatform=android_jar.parent.name,d8Version=d8.parent.name)
        (output/'build-metadata.json').write_text(json.dumps(metadata,indent=2))
        return jar,metadata
    finally:(output/'hierarchy-build.log').write_text('\n'.join(log))


def prepare_native_hierarchy(device,output):
    jar,metadata=build_native_hierarchy(output/'host-tools/hierarchy')
    remote='/data/local/tmp/body-frame-qa-hierarchy-'+metadata['jarSha256'][:16]+'.jar'
    device.run('push',str(jar),remote)
    device.shell('chmod','0444',remote)
    device.native_hierarchy_jar=remote
    return metadata


class AdbTransportError(RuntimeError):
    """The selected emulator is offline or no longer registered with ADB."""


def adb_disconnected(output):
    return bool(re.search(r"\bdevice offline\b|\bdevice (?:'[^']+' )?not found\b|no devices/emulators found", output, re.I))


def verify_project_capture_emulator(device, require_clean_install=False):
    """Allow the multi-project fixture only in the reviewed hosted recapture job."""
    expected = {
        'GITHUB_ACTIONS': 'true',
        'RUNNER_ENVIRONMENT': 'github-hosted',
        'GITHUB_REPOSITORY': 'hebi10/travelframe',
        'GITHUB_EVENT_NAME': 'workflow_dispatch',
        'GITHUB_WORKFLOW': 'Body Frame recapture verified existing APK',
    }
    if any(os.environ.get(key) != value for key, value in expected.items()):
        raise RuntimeError('Project capture requires the hosted disposable recapture workflow')
    if os.environ.get('BODY_FRAME_STORE_DEMO_FIXTURES') == '1':
        raise RuntimeError('Project capture requires generated monochrome fixtures')
    if device.shell('getprop', 'ro.kernel.qemu', timeout=10).strip() != '1':
        raise RuntimeError('Project capture requires an Android emulator')
    if require_clean_install:
        packages = device.shell('pm', 'list', 'packages', '-u', PACKAGE, timeout=10).splitlines()
        if any(not line.strip().startswith('package:') for line in packages if line.strip()):
            raise RuntimeError('Cannot establish whether the emulator package is clean')
        if f'package:{PACKAGE}' in {line.strip() for line in packages}:
            raise RuntimeError('Project capture refuses an existing app installation or data')
        device.project_capture_clean_install = True
    elif not getattr(device, 'project_capture_clean_install', False):
        raise RuntimeError('Project capture requires the previously verified clean installation')


class Device:
    def __init__(self, serial=None):
        self.prefix = ['adb'] + (['-s', serial] if serial else [])
        self.native_hierarchy_jar=None
        self.command_stderr=''
        self.hierarchy_sequence=0

    def transport_disconnected(self):
        try:
            state = subprocess.run([*self.prefix, 'get-state'], capture_output=True, timeout=4)
        except (OSError, subprocess.TimeoutExpired):
            return False
        return state.stdout.strip() == b'offline' or adb_disconnected(state.stderr.decode(errors='replace'))

    def run(self, *args, binary=False, check=True, data=None, timeout=120):
        try:
            result = subprocess.run([*self.prefix, *map(str, args)], input=data,
                                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
        except subprocess.TimeoutExpired as error:
            if check and self.transport_disconnected():
                raise AdbTransportError(f'adb {args}: emulator disconnected during command timeout') from error
            raise
        self.command_stderr=result.stderr.decode(errors='replace')
        if check and result.returncode:
            if adb_disconnected(self.command_stderr) or (not self.command_stderr.strip() and self.transport_disconnected()):
                raise AdbTransportError(f'adb {args}: {self.command_stderr.strip() or "emulator disconnected"}')
            detail = self.command_stderr.strip() or result.stdout.decode(errors='replace').strip()
            raise RuntimeError(f'adb {args} exited {result.returncode}: {detail or "no output"}')
        return result.stdout if binary else result.stdout.decode(errors='replace')

    def shell(self, *args, **kwargs):
        return self.run('shell', shlex.join(list(map(str, args))), **kwargs)

    def retain_preclick(self,target,attributes,required):
        remote=target+'.preclick.png'
        if required and attributes.get('preclick-screenshot-path')!=remote:
            raise RuntimeError('Native preclick PNG path does not match this action')
        image=self.run('exec-out','cat',remote,binary=True,check=required,timeout=10)
        if not image and not required:return None
        if not isinstance(image,bytes) or len(image)<33 or image[:8]!=b'\x89PNG\r\n\x1a\n' or image[12:16]!=b'IHDR':
            raise RuntimeError('Native preclick evidence is not a valid PNG header')
        width,height=struct.unpack('>II',image[16:24])
        if width<=0 or height<=0:raise RuntimeError('Native preclick PNG has invalid dimensions')
        policy=attributes.get('activation-policy')
        if required and policy not in ('strict-full-visible','native-semantic-after-show'):
            raise RuntimeError('Native preclick evidence lacks an explicit activation policy')
        captured_at=int(attributes.get('preclick-screenshot-at-ms','0'))
        if required and captured_at<=0:raise RuntimeError('Native preclick PNG capture timestamp is absent')
        record=dict(remotePath=remote,sha256=hashlib.sha256(image).hexdigest(),width=width,height=height,
                    capturedAtMs=captured_at,activationPolicy=policy,requiresVisualReview=True,
                    policyTrace={key:value for key,value in attributes.items() if key in (
                        'activation-policy','ancestor-clip-conflict','semantic-eligible-candidate-count',
                        'fully-visible-candidate-count','candidate-details','click-target-bounds',
                        'click-window-bounds','click-window-package','show-on-screen-action-count',
                        'show-on-screen-result','click-action-count')})
        directory=getattr(self,'capture_directory',None)
        if directory:
            folder=Path(directory)/'diagnostics/hierarchy-dumps';folder.mkdir(parents=True,exist_ok=True)
            path=folder/f'action-{self.hierarchy_sequence:04}.preclick.png';path.write_bytes(image)
            record['png']=str(path.relative_to(directory))
        return record

    def dump(self,click_label=None):
        if not self.native_hierarchy_jar:
            return self._dump_once(click_label)
        # Android 9 can lose the active root across successive modal observations.
        # Each read starts a new connection and uses a unique path. Never replay actions.
        android9 = os.environ.get('EXPECTED_ANDROID_SDK') == '28'
        if click_label is not None:
            # This distinct error is only emitted before the first snapshot, never
            # after a reveal, a click, or an ambiguous acknowledgement.
            marker = 'BODY_FRAME_QA_HIERARCHY_FAILED java.io.IOException: BODY_FRAME_QA_NO_ROOT_BEFORE_ACTION'
            retries = 1 if android9 else 0
        else:
            marker = 'BODY_FRAME_QA_HIERARCHY_FAILED java.io.IOException: No refreshed visible active-window root within 8 seconds'
            retries = 3 if android9 else 1
        for attempt in range(retries):
            try:
                return self._dump_once(click_label)
            except RuntimeError as error:
                if (isinstance(error, AdbTransportError) or marker not in str(error)
                        or 'BODY_FRAME_QA_HIERARCHY_CLICKED' in str(error)
                        or 'BODY_FRAME_QA_HIERARCHY_DISCONNECT_FAILED' in str(error)):
                    raise
                print(f'Fresh hierarchy unavailable at observation {self.hierarchy_sequence}; '
                      f'reconnecting for initial read {attempt + 1}/{retries}', flush=True)
                time.sleep(0.5 * (attempt + 1))
        return self._dump_once(click_label)

    def _dump_once(self,click_label):
        self.hierarchy_sequence+=1
        target='/data/local/tmp/body-frame-qa-'+uuid.uuid4().hex+'.xml'
        backend='native-no-idle' if self.native_hierarchy_jar else 'legacy-uiautomator'
        evidence=dict(sequence=self.hierarchy_sequence,backend=backend,remotePath=target,startedAt=datetime.now(timezone.utc).isoformat(),requestedClickLabel=click_label,acknowledged=False)
        unacknowledged_xml=None
        transport_lost = False
        try:
            self.shell('rm','-f',target)
            if self.native_hierarchy_jar:
                extra=['--click-label',click_label] if click_label is not None else []
                output=self.shell('env','CLASSPATH='+self.native_hierarchy_jar,'app_process','/system/bin','BodyFrameQaHierarchy',target,*extra,timeout=30)
                accepted=[('BODY_FRAME_QA_HIERARCHY_CLICKED ' if click_label is not None else 'BODY_FRAME_QA_HIERARCHY_DUMPED ')+target]
            else:
                if click_label is not None:raise RuntimeError('Semantic activation requires the prepared native hierarchy helper')
                output=self.shell('uiautomator','dump','--compressed',target,timeout=30)
                accepted=['UI hierchary dumped to: '+target,'UI hierarchy dumped to: '+target]
            evidence.update(stdout=output,stderr=self.command_stderr)
            if not any(ack in output.splitlines() for ack in accepted):
                raise RuntimeError('Hierarchy command did not acknowledge a newly written XML file: '+output+' '+self.command_stderr)
            raw=self.run('exec-out','cat',target,timeout=15)
            xml=raw[raw.index('<'):];root=ET.fromstring(xml)
            if root.tag!='hierarchy':raise RuntimeError('Fresh hierarchy output has an unexpected root')
            if click_label is not None and (root.get('action')!='accessibility-click' or root.get('requested-click-label')!=click_label):
                raise RuntimeError('Native action acknowledgement lacks matching preaction label evidence')
            evidence.update(acknowledged=True,xmlSha256=hashlib.sha256(xml.encode()).hexdigest(),completedAt=datetime.now(timezone.utc).isoformat(),rootAttributes=root.attrib)
            if click_label is not None:
                click_count=int(root.get('click-action-count','-1'))
                if click_count!=1:raise RuntimeError('Native click acknowledgement must record exactly one click action')
                show_count=int(root.get('show-on-screen-action-count','0'))
                if show_count not in (0,1):raise RuntimeError('Native show-on-screen action exceeded its one-action bound')
                evidence.update(nativeActionCount=click_count,nativeClickActionCount=click_count,nativeShowOnScreenActionCount=show_count)
                evidence['preclickScreenshot']=self.retain_preclick(target,root.attrib,required=True)
            self.last_hierarchy_evidence=evidence
            return xml
        except Exception as error:
            transport_lost = isinstance(error, AdbTransportError)
            evidence.update(error=str(error),stderr=self.command_stderr,acknowledged=False)
            if click_label is not None and not transport_lost:
                try:
                    raw=self.run('exec-out','cat',target,check=False,timeout=5)
                    if raw.strip():
                        unacknowledged_xml=raw
                        evidence['unacknowledgedXmlSha256']=hashlib.sha256(raw.encode()).hexdigest()
                        try:evidence['unacknowledgedRootAttributes']=ET.fromstring(raw).attrib
                        except ET.ParseError as parse_error:evidence['unacknowledgedXmlParseError']=str(parse_error)
                except Exception as diagnostic_error:evidence['unacknowledgedXmlReadError']=str(diagnostic_error)
                try:
                    screenshot=self.retain_preclick(target,evidence.get('unacknowledgedRootAttributes',{}),required=False)
                    if screenshot:evidence['unacknowledgedPreclickScreenshot']=screenshot
                except Exception as diagnostic_error:evidence['unacknowledgedPreclickReadError']=str(diagnostic_error)
            raise
        finally:
            directory=getattr(self,'capture_directory',None)
            folder=Path(directory)/'diagnostics/hierarchy-dumps' if directory else None
            if folder:folder.mkdir(parents=True,exist_ok=True)
            archive_error=None
            if click_label is not None and not transport_lost:
                evidence['acquisitionSnapshots']=[]
                try:
                    listing=self.shell('find','/data/local/tmp','-maxdepth','1','-type','f','-name',Path(target).name+'.attempt-*.xml',timeout=5)
                    paths=sorted((path for path in listing.splitlines() if re.fullmatch(re.escape(target)+r'\.attempt-\d+\.xml',path)),key=lambda path:int(re.search(r'\.attempt-(\d+)\.xml$',path)[1]))
                    for remote in paths:
                        item=dict(remotePath=remote)
                        try:
                            content=self.run('exec-out','cat',remote,timeout=5)
                            item['sha256']=hashlib.sha256(content.encode()).hexdigest()
                            try:item['rootAttributes']=ET.fromstring(content).attrib
                            except ET.ParseError as parse_error:item['parseError']=str(parse_error)
                            if folder:
                                attempt=re.search(r'\.attempt-(\d+)\.xml$',remote)[1]
                                local=folder/f'action-{self.hierarchy_sequence:04}-attempt-{int(attempt):03}.xml';local.write_text(content)
                                item['xml']=str(local.relative_to(directory))
                        finally:self.shell('rm','-f',remote,check=False,timeout=5)
                        evidence['acquisitionSnapshots'].append(item)
                except Exception as error:
                    evidence['acquisitionArchiveError']=str(error)
                    if 'error' not in evidence:archive_error=RuntimeError('Native acquisition snapshots could not be retained: '+str(error))
            try:
                if not transport_lost:
                    self.shell('rm','-f',target,*([target+'.preclick.png'] if click_label is not None else []),timeout=5)
            except (RuntimeError, subprocess.TimeoutExpired) as error:
                evidence['cleanupError'] = str(error)
                if 'error' not in evidence and isinstance(error, (AdbTransportError, subprocess.TimeoutExpired)):
                    raise
            finally:
                if folder:
                    if click_label is not None and evidence.get('acknowledged'):
                        action_path=folder/f'action-{self.hierarchy_sequence:04}.xml';action_path.write_text(xml)
                        evidence['preactionXml']=str(action_path.relative_to(directory))
                    if unacknowledged_xml is not None:
                        action_path=folder/f'action-{self.hierarchy_sequence:04}.unacknowledged.xml';action_path.write_text(unacknowledged_xml)
                        evidence['unacknowledgedActionXml']=str(action_path.relative_to(directory))
                    (folder/f'dump-{self.hierarchy_sequence:04}.json').write_text(json.dumps(evidence,indent=2,ensure_ascii=False))
            if archive_error:raise archive_error

    def open(self, route, restart=True):
        if restart:
            self.shell('am', 'force-stop', PACKAGE)
        self.shell('am', 'start', '-W', '-a', 'android.intent.action.VIEW',
                   '-d', 'bodyframe://' + route, '-p', PACKAGE, timeout=45)
        time.sleep(2)

    def ready(self, expected, seconds=45):
        deadline = time.monotonic()+seconds
        last = ''
        while time.monotonic() < deadline:
            try:
                last = self.dump()
                strings = ui_strings(last)
                if "Pixel Launcher isn't responding" in strings:
                    raise RuntimeError('Android system Pixel Launcher ANR is covering the app; not an app UI failure')
                fatal = ['Unmatched Route', 'Render Error', 'Unable to load script', 'Something went wrong']
                if any(marker in text for text in strings for marker in fatal):
                    raise RuntimeError('Native app displays a JavaScript/navigation error')
                if all(any(marker in text for text in strings) for marker in expected):
                    return last
            except (subprocess.TimeoutExpired, ET.ParseError, ValueError):
                pass
            time.sleep(2)
        raise RuntimeError(f'Expected UI did not appear: {expected}; visible={ui_strings(last) if last else []}')

    def viewport(self):
        w,h=map(int,re.findall(r'(\d+)x(\d+)',self.shell('wm','size'))[-1])
        density=int(re.findall(r'\d+',self.shell('wm','density'))[-1])
        return usable_viewport(w,h,density,self.shell('dumpsys','window','displays',check=False))

    def find_control(self,label,match='exact',search='default'):
        if search not in {'default','below'}:raise ValueError('Unknown control search policy')
        viewport=self.viewport()
        attempts=13 if search=='below' else 7
        for attempt in range(attempts):
            xml=self.dump()
            try:
                point=target_bounds(xml,label,match=match,viewport=viewport)
            except RuntimeError as error:
                reverse=(error.direction=='up') if isinstance(error,ControlOutsideViewport) else (search=='default' and attempt>=3)
                diagnostic=self.search_snapshot(label,attempt,xml,viewport,'searching',str(error),reverse) if search=='below' else None
                if attempt==attempts-1:raise
                if not self.scroll_down(reverse=reverse):raise error
                if diagnostic:
                    diagnostic['swipe']=getattr(self,'last_scroll_gesture',None)
                    self.write_search_metadata(diagnostic)
            else:
                if search=='below':self.search_snapshot(label,attempt,xml,viewport,'control-visible',point=point)
                return point

    def write_search_metadata(self,record):
        path=record.get('_metadata_path')
        if path:
            Path(path).write_text(json.dumps({key:value for key,value in record.items() if not key.startswith('_')},indent=2,ensure_ascii=False))

    def search_snapshot(self,label,step,xml,viewport,state,error=None,reverse=False,point=None):
        directory=getattr(self,'capture_directory',None)
        if directory is None:return None
        folder=Path(directory)/'diagnostics'/'project-submit-search';folder.mkdir(parents=True,exist_ok=True)
        prefix=folder/f'step-{step:02}'
        root=ET.fromstring(xml)
        scrolls=[dict(bounds=node.get('bounds'),className=node.get('class')) for node in root.iter('node')
                 if node.get('scrollable')=='true' and node.get('package')==PACKAGE]
        record=dict(step=step,label=label,searchPolicy='known-below',state=state,error=error,viewport=viewport,
                    nextScrollDirection='up' if reverse else 'down',point=point,scrollContainers=scrolls,
                    xmlCapturedAt=datetime.now(timezone.utc).isoformat(),visibleText=ui_strings(xml),
                    xml=str(prefix.with_suffix('.xml').relative_to(directory)),png=str(prefix.with_suffix('.png').relative_to(directory)),
                    _metadata_path=str(prefix.with_suffix('.json')))
        prefix.with_suffix('.xml').write_text(xml)
        image=self.run('exec-out','screencap','-p',binary=True)
        if image[:8]!=b'\x89PNG\r\n\x1a\n':raise RuntimeError('Search diagnostic screencap was not a native PNG')
        prefix.with_suffix('.png').write_bytes(image)
        record['pngCapturedAt']=datetime.now(timezone.utc).isoformat()
        self.write_search_metadata(record)
        self.search_diagnostics.append(str(prefix.with_suffix('.json').relative_to(directory)))
        return record

    def scroll_down(self,reverse=False):
        root=ET.fromstring(self.dump())
        areas=[]
        for node in root.iter('node'):
            if node.get('scrollable')=='true' and node.get('package')==PACKAGE:
                coords=list(map(int,re.findall(r'\d+',node.get('bounds',''))))
                if len(coords)==4 and coords[2]>coords[0] and coords[3]>coords[1]:
                    area = (coords[2] - coords[0]) * (coords[3] - coords[1])
                    areas.append((area, coords, node))
        if areas:
            _, (x1,y1,x2,y2), container = max(areas, key=lambda item: item[0])
        else:
            return False  # Never turn a missing/clipped footer into a swipe on its dismissing backdrop.
        start=int(y1+(y2-y1)*.85);end=int(y1+(y2-y1)*.25)
        if reverse:start,end=end,start
        # A dropped swipe can open the setting under its first touch. Prefer
        # the centre, then an inset gutter within the same scrollable view.
        blocked = []
        for child in container.iter('node'):
            if child.get('clickable') != 'true' or child.get('enabled') == 'false': continue
            bounds = list(map(int, re.findall(r'-?\d+', child.get('bounds', ''))))
            if len(bounds) == 4 and bounds[1] <= start < bounds[3]:
                blocked.append((bounds[0], bounds[2]))
        centre = (x1 + x2) // 2
        inset = max(1, (x2 - x1) // 15)
        x = next((p for p in (centre, x1 + inset, x2 - inset)
                  if x1 < p < x2 and not any(left <= p < right for left, right in blocked)), centre)
        self.last_scroll_gesture=dict(x=x,startY=start,endY=end,durationMs=350,scrollBounds=[x1,y1,x2,y2])
        self.shell('input','swipe',x,start,x,end,350)
        time.sleep(.5)
        return True

    def storage(self):
        # Read a snapshot without stopping/restarting the app or changing its quota.
        for attempt in range(3):
            try:
                with tempfile.TemporaryDirectory() as temporary:
                    path=Path(temporary)/'RKStorage'
                    path.write_bytes(self.run('exec-out','run-as',PACKAGE,'cat','databases/RKStorage',binary=True))
                    for suffix in ('-wal','-shm'):
                        data=self.run('exec-out','run-as',PACKAGE,'cat','databases/RKStorage'+suffix,binary=True,check=False)
                        if data: Path(str(path)+suffix).write_bytes(data)
                    with sqlite3.connect(path) as db: return dict(db.execute('SELECT key,value FROM catalystLocalStorage'))
            except sqlite3.Error:
                if attempt==2: raise
                time.sleep(.3)

    def tap(self,label,match='exact',search='default'):
        x,y=self.find_control(label,match=match,search=search)
        self.shell('input', 'tap', x, y)
        time.sleep(1)

    def activate(self,label,search='default',prequery=True):
        """Invoke one frontend accessibility action in the same fresh connection."""
        if not self.native_hierarchy_jar:raise RuntimeError('Native accessibility activation is unavailable; no coordinate fallback is allowed')
        point=self.find_control(label,search=search) if prequery else None  # Never tap this coordinate; direct mode preserves the open IME.
        xml=self.dump(click_label=label)
        proof=self.last_hierarchy_evidence
        if not proof.get('acknowledged') or proof.get('nativeActionCount')!=1:
            raise RuntimeError('Exactly one acknowledged native accessibility action is required')
        return dict(method='AccessibilityNodeInfo.ACTION_CLICK',label=label,nativeActionCount=1,nativeClickActionCount=1,
                    nativeShowOnScreenActionCount=proof.get('nativeShowOnScreenActionCount',0),prequeryPoint=point,physicalPrequeryActionCount=0 if not prequery else None,preactionAttributes=ET.fromstring(xml).attrib,hierarchyAction=proof)

    def open_control(self,label,expected,match='exact'):
        """Retry one missed tap only while its actual modal postcondition is absent."""
        for attempt in range(2):
            current=self.dump()
            strings=ui_strings(current)
            if all(any(marker in text for text in strings) for marker in expected):return current
            self.tap(label,match=match)
            try:return self.ready(expected,seconds=10)
            except AdbTransportError:
                raise
            except RuntimeError:
                # Recheck before retrying; an animation may have completed meanwhile.
                current=self.dump();strings=ui_strings(current)
                if all(any(marker in text for text in strings) for marker in expected):return current
                if attempt:raise
        raise RuntimeError('Control did not open its expected modal')

    def seed(self, populated, font_size='medium', theme_mode='dark', intro_seen=True,
             multi_project=False):
        self.qa_synthetic_video_fixture = None
        if multi_project:
            if not populated:
                raise ValueError('Multi-project capture requires the populated synthetic fixture')
            verify_project_capture_emulator(self)
        self.shell('am', 'force-stop', PACKAGE)
        app_dir = self.shell('run-as', PACKAGE, 'pwd').strip()
        if not re.fullmatch(r'/data/(?:user/\d+|data)/com\.haebi\.photoguide', app_dir):
            raise RuntimeError(f'Unexpected app-private directory: {app_dir}')
        self.shell('run-as', PACKAGE, 'mkdir', '-p', 'databases', f'files/photos/{PROJECT}', f'files/photo-previews/{PROJECT}')
        if populated:
            for index in range(1, 4):
                for folder in ['photos','photo-previews']:
                    relative = f'files/{folder}/{PROJECT}/photo-qa-demo-photo-{index}.jpg'
                    self.shell('run-as', PACKAGE, 'sh', '-c', f'cat > {relative}', data=fixture_jpeg(index,folder=='photo-previews'))
        with tempfile.TemporaryDirectory() as temporary:
            db = Path(temporary) / 'RKStorage'
            write_storage(db, fixture_values(app_dir, populated, font_size, theme_mode,
                                             intro_seen=intro_seen, multi_project=multi_project))
            self.shell('run-as', PACKAGE, 'rm', '-f', 'databases/RKStorage-wal', 'databases/RKStorage-shm', 'databases/RKStorage-journal')
            self.shell('run-as', PACKAGE, 'sh', '-c', 'cat > databases/RKStorage', data=db.read_bytes())
        if populated and not multi_project and os.environ.get('BODY_FRAME_STORE_DEMO_FIXTURES') != '1':
            self.qa_synthetic_video_fixture = dict(appDirectory=app_dir, projectId=PROJECT,
                                                   photoIds=[f'qa-demo-photo-{index}' for index in range(1, 4)])
        return app_dir


def recover_launcher_anr(device, output):
    """Recover only the Pixel Launcher ANR on a disposable Android emulator.

    Do not dismiss an app or unrelated system crash as a QA pass. The recovery
    is bounded to one attempt and preserves a screenshot and XML evidence.
    """
    if device.shell('getprop', 'ro.kernel.qemu').strip() != '1':
        raise RuntimeError('Launcher recovery is restricted to a disposable Android emulator')
    current = device.dump()
    visible = ui_strings(current)
    launcher_message = "Pixel Launcher isn't responding"
    if launcher_message not in visible:
        return dict(status='healthy', recovered=False)
    if 'Close app' not in visible or 'Wait' not in visible:
        raise RuntimeError('Unrecognized launcher ANR; preserve the failure without tapping another app')
    output.mkdir(parents=True, exist_ok=True)
    (output / 'launcher-anr.before.xml').write_text(current, encoding='utf-8')
    image = device.run('exec-out', 'screencap', '-p', binary=True)
    if image[:8] != b'\x89PNG\r\n\x1a\n':
        raise RuntimeError('Launcher ANR screenshot is not a PNG; refusing unverified recovery')
    (output / 'launcher-anr.before.png').write_bytes(image)
    device.shell('am', 'force-stop', 'com.google.android.apps.nexuslauncher')
    device.shell('input', 'keyevent', 'KEYCODE_BACK')
    time.sleep(2)
    after = device.dump()
    (output / 'launcher-anr.after.xml').write_text(after, encoding='utf-8')
    if launcher_message in ui_strings(after):
        raise RuntimeError('Pixel Launcher ANR persisted after one bounded emulator-only recovery')
    return dict(status='recovered', recovered=True,
                reason='Pixel Launcher ANR before first app capture',
                originalDialog=launcher_message)


def capture(device, directory, name, route, expected, action=None, open_route=True):
    if name == 'camera':
        # Both controls are already mounted while the seeded project is loading.
        expected = [*expected, '3 / 100', '프로젝트 4번째 사진']
    record = dict(profile=directory.name, screen=name, route=route, expected=expected, startedAt=datetime.now(timezone.utc).isoformat())
    device.capture_directory=directory
    device.search_diagnostics=[]
    try:
        if open_route:
            device.open(route)
        if action:
            if callable(action):
                evidence=action(device)
                if evidence is not None: record['actionEvidence']=evidence
            else:
                device.ready(action[0])
                device.open_control(action[1],expected,match=action[2] if len(action)>2 else 'exact')
        xml = device.ready(expected)
        if name=='video-overlay':
            device.find_control('우측 하단')
            xml=device.ready(expected)
        if name in {'video-photos','video-interval','video-quality','video-ratio','video-overlay'}:
            record['optionSheetEvidence']=option_sheet_evidence(xml,device.viewport(),require_scroll=name=='video-overlay')
        if name=='camera':record['cameraHeaderEvidence']=camera_header_evidence(xml)
        foreground = device.shell('dumpsys', 'activity', 'activities')
        resumed = '\n'.join(line for line in foreground.splitlines() if 'ResumedActivity' in line or 'topResumedActivity' in line)
        if PACKAGE not in resumed:
            raise RuntimeError(f'App is not foreground: {resumed}')
        image = device.run('exec-out', 'screencap', '-p', binary=True)
        if image[:8] != b'\x89PNG\r\n\x1a\n':
            raise RuntimeError('Native screencap did not produce a PNG')
        width, height = struct.unpack('>II', image[16:24])
        (directory / f'{name}.png').write_bytes(image)
        (directory / f'{name}.xml').write_text(xml)
        record.update(status='captured', width=width, height=height,
                      sha256=hashlib.sha256(image).hexdigest(), visibleText=ui_strings(xml), foreground=resumed)
    except Exception as error:
        record.update(status='failed', error=str(error))
        if isinstance(error, AdbTransportError):
            record['failureKind'] = 'adb-transport'
            (directory / f'{name}.json').write_text(json.dumps(record, indent=2, ensure_ascii=False))
            raise
        try:
            (directory / f'{name}.failure.png').write_bytes(device.run('exec-out', 'screencap', '-p', binary=True, timeout=8))
            (directory / f'{name}.failure.xml').write_text(device.dump())
        except Exception as diagnostics_error:
            record['diagnosticsError'] = str(diagnostics_error)
    if device.search_diagnostics:record['controlSearchDiagnostics']=device.search_diagnostics
    (directory / f'{name}.json').write_text(json.dumps(record, indent=2, ensure_ascii=False))
    detail=': '+record['error'] if record['status']=='failed' else ''
    print(f"{directory.name}/{name}: {record['status']}{detail}", flush=True)
    return record


def validate_project_capture_trust(trust, apk_sha256):
    """Require the existing recapture verifier's exact APK and matching app tree."""
    fingerprint = trust.get('selectedClientTreeFingerprint')
    selected = trust.get('selectedRun')
    if (trust.get('clientMatch') is not True or
            str(trust.get('apkSha256', '')).lower() != apk_sha256.lower() or
            str(trust.get('expectedApkSha256', '')).lower() != apk_sha256.lower() or
            not isinstance(fingerprint, str) or not re.fullmatch(r'[a-f0-9]{64}', fingerprint) or
            fingerprint != trust.get('currentClientTreeFingerprint') or
            not isinstance(selected, dict) or selected.get('repository') != 'hebi10/travelframe'):
        raise RuntimeError('Project capture requires the verified exact APK and matching client tree')


def inspect_project_capture_network(device):
    """Read back settings, Wi-Fi service state and Android's current networks."""
    wifi_raw = device.shell('settings', 'get', 'global', 'wifi_on', timeout=10)
    mobile_raw = device.shell('settings', 'get', 'global', 'mobile_data', timeout=10)
    wifi, mobile = wifi_raw.strip(), mobile_raw.strip()
    wifi_dump = device.shell('dumpsys', 'wifi', timeout=20)
    connectivity = device.shell('dumpsys', 'connectivity', timeout=20)
    settings = device.shell('settings', 'list', 'global', timeout=20)
    subscription_rows = re.findall(r'(?m)^(mobile_data\d+)=(.*)\r?$', settings)
    subscriptions = {key: value.strip() for key, value in subscription_rows}
    global_rows = [value.strip() for value in re.findall(r'(?m)^mobile_data=(.*)\r?$', settings)]
    subscription_values = list(subscriptions.values())
    subscription_valid = (len(subscriptions) == len(subscription_rows) and
                          all(value in ('0', '1', 'null') for value in subscription_values))
    subscription_settings_off = (None if not subscription_valid else False if '1' in subscription_values else
                                 None if not subscription_values or 'null' in subscription_values else True)
    mobile_setting_off = {'0': True, '1': False, 'null': None}.get(mobile)
    mobile_settings_readable = (
        mobile in ('0', '1', 'null') and len(global_rows) <= 1 and
        (not global_rows or global_rows[0] == mobile) and
        subscription_valid)
    wifi_states = re.findall(r'(?im)^Wi-Fi is (enabled|disabled|enabling|disabling)[ \t]*\r?$', wifi_dump)
    # Count even malformed duplicates, but accept only complete top-level headers.
    defaults = re.findall(r'(?im)^[ \t]*Active default network:.*$', connectivity)
    current_headers = re.findall(r'(?im)^[ \t]*Current Networks:', connectivity)
    # A complete AOSP dump ends this section at the next known top-level header.
    # End-of-output alone cannot distinguish an empty list from a truncated dump.
    section = re.search(
        r'(?ms)^Current Networks:[ \t]*\r?\n(.*?)'
        r'(?P<next_section>^(?:Network Requests|Status for known UIDs):[ \t]*\r?\n)',
        connectivity)
    current_lines = None
    if section:
        rows = [line for line in section.group(1).splitlines() if line.strip()]
        # Android 10/11 print a separate policy before the UID header. It is not
        # an end marker: any additional row, including a non-default VPN, fails.
        if (section.group('next_section').strip() == 'Status for known UIDs:' and
                len(rows) == 1 and re.fullmatch(r'Restrict background: (?:true|false)', rows[0])):
            rows = []
        current_lines = [line.strip().lower() for line in rows]
    evidence = dict(
        wifiSettingOff=wifi == '0',
        wifiServiceDisabled=[state.lower() for state in wifi_states] == ['disabled'],
        mobileDataSettingsReadable=mobile_settings_readable,
        noActiveDefaultNetwork=len(defaults) == 1 and bool(re.fullmatch(
            r'Active default network:[ \t]*none[ \t]*\r?', defaults[0], re.I)),
        currentNetworksParsed=section is not None and len(current_headers) == 1,
        noCurrentNetworks=current_lines in ([], ['none'], ['none.']))
    # Mobile data settings are preferences: they do not by themselves prove a
    # connection or its absence. Preserve them, but reject malformed/contradictory reads.
    evidence['verified'] = all(evidence.values())
    evidence.update(wifiSettingValue=wifi, mobileDataSettingValue=mobile,
                    wifiSettingRaw=wifi_raw, mobileDataSettingRaw=mobile_raw,
                    mobileDataSettingOff=mobile_setting_off,
                    mobileDataSettingStatus={'0': 'off', '1': 'on', 'null': 'unknown'}.get(mobile, 'invalid'),
                    networkObservationScope='One Wi-Fi/network-list observation; GSM and stability checked separately',
                    currentNetworksNextSection=section.group('next_section').strip() if section else None,
                    subscriptionSettingsOff=subscription_settings_off,
                    subscriptionSettingsStatus=('invalid' if not subscription_valid else
                                                'unknown' if subscription_settings_off is None else
                                                'observed-off' if subscription_settings_off else 'observed-on'),
                    subscriptionSettingsScope='Observed keys only; absence does not verify all subscriptions',
                    mobileDataBySubscription=subscriptions,
                    mobileDataSubscriptionRows=[{'key': key, 'value': value.strip()}
                                                for key, value in subscription_rows])
    return evidence


def wait_for_project_capture_network_off(device, seconds=30):
    deadline = time.monotonic() + seconds
    evidence = dict(verified=False)
    attempts, consecutive = [], 0
    while time.monotonic() < deadline:
        evidence = inspect_project_capture_network(device)
        gsm = hosted_emulator_gsm_status(device)
        evidence['gsmStatus'] = gsm
        evidence['gsmDataUnregistered'] = (gsm.get('dataStateUnambiguous') is True and
                                           gsm.get('dataState') in ('unregistered', 'off'))
        evidence['verified'] = evidence['verified'] and evidence['gsmDataUnregistered']
        attempts.append(dict(at=datetime.now(timezone.utc).isoformat(), inspection=dict(evidence)))
        consecutive = consecutive + 1 if evidence['verified'] else 0
        if consecutive == 2:
            evidence.update(networkStableObservations=2, networkAttempts=attempts,
                            networkScope='Two observations before app launch; continuous isolation not proven')
            return evidence
        time.sleep(1)
    evidence.update(verified=False, networkStableObservations=consecutive, networkAttempts=attempts)
    return evidence


def hosted_emulator_serial(device):
    """Refuse console commands unless the target is the explicitly selected hosted emulator."""
    allowed_workflows = {'Body Frame recapture verified existing APK', 'Body Frame exact-main Android OS QA'}
    if (os.environ.get('GITHUB_ACTIONS') != 'true' or os.environ.get('RUNNER_ENVIRONMENT') != 'github-hosted'
            or os.environ.get('GITHUB_REPOSITORY') != 'hebi10/travelframe'
            or os.environ.get('GITHUB_EVENT_NAME') != 'workflow_dispatch'
            or os.environ.get('GITHUB_WORKFLOW') not in allowed_workflows):
        raise RuntimeError('Emulator console requires the approved GitHub-hosted manual QA workflow')
    serial = os.environ.get('ANDROID_SERIAL', '')
    match = re.fullmatch(r'emulator-(\d+)', serial)
    if not match or not (5554 <= int(match.group(1)) <= 5682) or int(match.group(1)) % 2:
        raise RuntimeError('An explicit Android emulator serial is required')
    if device.prefix not in (['adb'], ['adb', '-s', serial]):
        raise RuntimeError('ADB target does not match the selected emulator serial')
    if device.shell('getprop', 'ro.kernel.qemu', timeout=10).strip() != '1':
        raise RuntimeError('Emulator console refuses a physical Android device')
    if device.run('get-state', timeout=10).strip() != 'device':
        raise AdbTransportError('Selected emulator transport is not connected')
    return serial


def disable_wifi_for_android_qa(device, sdk=None):
    """Use one scoped root command only for the approved hosted API 26 image."""
    hosted_manual_qa = (os.environ.get('GITHUB_ACTIONS') == 'true' and
                        os.environ.get('RUNNER_ENVIRONMENT') == 'github-hosted' and
                        os.environ.get('GITHUB_REPOSITORY') == 'hebi10/travelframe' and
                        os.environ.get('GITHUB_EVENT_NAME') == 'workflow_dispatch' and
                        os.environ.get('GITHUB_WORKFLOW') in {
                            'Body Frame recapture verified existing APK', 'Body Frame exact-main Android OS QA'})
    if sdk is None and hosted_manual_qa:
        hosted_emulator_serial(device)
        sdk = device.shell('getprop', 'ro.build.version.sdk', timeout=10).strip()
        if not sdk.isdecimal():
            raise RuntimeError('Actual Android SDK is missing')
    if str(sdk) == '26':
        hosted_emulator_serial(device)
        build_type = device.shell('getprop', 'ro.build.type', timeout=10).strip()
        debuggable = device.shell('getprop', 'ro.debuggable', timeout=10).strip()
        if build_type != 'userdebug' or debuggable != '1':
            raise RuntimeError('API 26 Wi-Fi setup requires userdebug and ro.debuggable=1')
        response = device.shell('su', '0', 'svc', 'wifi', 'disable', timeout=30)
        if re.search(r'(?i)securityexception|permission denied|not found|not allowed|\berror\b', response):
            raise RuntimeError('API 26 scoped Wi-Fi command reported failure: ' + response.strip())
        return response
    return device.shell('svc', 'wifi', 'disable', timeout=30)


class EmulatorConsoleError(RuntimeError):
    def __init__(self, message, response):
        super().__init__(message)
        self.response = response


def hosted_emulator_console(device, *command):
    serial = hosted_emulator_serial(device)
    prefix = ('-s', serial) if device.prefix == ['adb'] else ()
    result = device.run(*prefix, 'emu', *command, timeout=20)
    if re.search(r'(?im)^\s*KO(?:\s*:|\s|$)', result) or not re.search(r'(?im)^\s*OK\s*$', result):
        raise EmulatorConsoleError('Emulator console did not acknowledge the requested command', result)
    return result


def hosted_emulator_gsm_status(device):
    raw = hosted_emulator_console(device, 'gsm', 'status')
    states = re.findall(r'(?im)^\s*gsm\s+data\s+state:\s*([a-z]+)\s*$', raw)
    return {'raw': raw, 'dataState': states[0].lower() if len(states) == 1 else 'unknown',
            'dataStateUnambiguous': len(states) == 1}


def enable_hosted_emulator_airplane_mode(device, output):
    """One bounded attempt on a verified hosted emulator; not proof of disconnection."""
    output.mkdir(parents=True, exist_ok=True)
    path = output / 'airplane-mode-attempt.json'
    evidence = dict(status='FAIL', at=datetime.now(timezone.utc).isoformat(),
                    networkIsolationVerified=False)
    try:
        evidence['serial'] = hosted_emulator_serial(device)
        sdk = device.shell('getprop', 'ro.build.version.sdk', timeout=10).strip()
        if not sdk.isdecimal() or int(sdk) < 35:
            raise RuntimeError('Airplane-mode attempt is restricted to Android API 35 or newer')
        evidence['androidSdk'] = int(sdk)
        evidence['beforeSettingRaw'] = device.shell('settings', 'get', 'global', 'airplane_mode_on', timeout=10)
        response = device.shell('cmd', 'connectivity', 'airplane-mode', 'enable', timeout=30)
        evidence['commandResponse'] = response
        if re.search(r'(?i)\b(error|exception|unknown command)\b', response):
            raise RuntimeError('Airplane-mode command reported an error')
        evidence['afterCommandStatusRaw'] = device.shell('cmd', 'connectivity', 'airplane-mode', timeout=10)
        if evidence['afterCommandStatusRaw'].strip().lower() != 'enabled':
            raise RuntimeError('Airplane-mode status was not confirmed')
        evidence['status'] = 'COMMAND_CONFIRMED'
    except Exception as error:
        evidence['error'] = str(error)
        raise
    finally:
        path.write_text(json.dumps(evidence, indent=2, ensure_ascii=False), encoding='utf-8')
    return evidence


def prepare_hosted_emulator_radios(device, output, attempts=30):
    """Bounded, evidence-preserving radio setup on the selected hosted QEMU only."""
    output.mkdir(parents=True, exist_ok=True)
    evidence = {'status': 'FAIL', 'events': []}
    path = output / 'radio-preparation.json'

    def record(stage, **details):
        evidence['events'].append(dict(stage=stage, at=datetime.now(timezone.utc).isoformat(), **details))
        path.write_text(json.dumps(evidence, indent=2, ensure_ascii=False), encoding='utf-8')

    def wait_ready():
        for index in range(attempts):
            hosted_emulator_serial(device)
            boot = device.shell('getprop', 'sys.boot_completed', timeout=10).strip()
            services = {name: device.shell('service', 'check', name, timeout=10).strip()
                        for name in ('wifi', 'connectivity', 'phone')}
            ready = boot == '1' and all(re.fullmatch(r'Service\s+\S+:\s+found', value, re.I)
                                        for value in services.values())
            record('readiness', attempt=index + 1, bootCompleted=boot, services=services, ready=ready)
            if ready:
                return
            if index + 1 < attempts:
                time.sleep(2)
        raise RuntimeError('Emulator boot or Wi-Fi/connectivity/phone services did not become ready')

    def diagnostic(label):
        result = {}
        commands = {
            'wifiOn': ('settings', 'get', 'global', 'wifi_on'),
            'mobileData': ('settings', 'get', 'global', 'mobile_data'),
            'wifiDump': ('dumpsys', 'wifi'),
            'connectivityDump': ('dumpsys', 'connectivity'),
        }
        for name, command in commands.items():
            try:
                raw = device.shell(*command, timeout=20)
                if name.endswith('Dump'):
                    (output / f'{label}-{name}.txt').write_text(raw, encoding='utf-8')
                    result[name] = f'{label}-{name}.txt'
                else:
                    result[name] = raw
            except AdbTransportError:
                raise
            except (RuntimeError, OSError, subprocess.TimeoutExpired) as error:
                result[name] = {'unavailable': str(error)}
        try:
            settings = device.shell('settings', 'list', 'global', timeout=20)
            rows = re.findall(r'(?m)^(mobile_data\d+)=(.*)\r?$', settings)
            result['mobileDataSubscriptionRows'] = [{'key': key, 'value': value.strip()} for key, value in rows]
        except AdbTransportError:
            raise
        except (RuntimeError, OSError, subprocess.TimeoutExpired) as error:
            result['mobileDataBySubscription'] = {'unavailable': str(error)}
        try:
            result['gsmStatus'] = hosted_emulator_gsm_status(device)
        except AdbTransportError:
            raise
        except (RuntimeError, OSError, subprocess.TimeoutExpired) as error:
            result['gsmStatus'] = {'unavailable': str(error), 'response': getattr(error, 'response', None)}
        record(label, **result)

    try:
        hosted_emulator_serial(device)
        sdk = device.shell('getprop', 'ro.build.version.sdk', timeout=10).strip()
        if not sdk.isdecimal() or int(sdk) < 26:
            raise RuntimeError('Actual Android SDK is missing or unsupported')
        evidence['androidSdk'] = int(sdk)
        wait_ready()
        try:
            response = disable_wifi_for_android_qa(device, sdk)
            record('wifi-disable', attempt=1, method='su-single-command' if sdk == '26' else 'shell',
                   outcome='success', response=response)
        except Exception as error:
            record('wifi-disable', attempt=1, outcome='failure', error=str(error))
            try:
                diagnostic('wifi-disable-failure')
            except Exception as diagnostic_error:
                record('wifi-disable-diagnostic-failure', error=str(diagnostic_error))
            raise
        try:
            device.shell('svc', 'data', 'disable', timeout=30)
        except Exception as error:
            record('mobile-data-disable', outcome='failure', error=str(error))
            raise
        record('mobile-data-disable', outcome='success')
        try:
            acknowledgement = hosted_emulator_console(device, 'gsm', 'data', 'off')
        except EmulatorConsoleError as error:
            record('gsm-data-off', outcome='failure', error=str(error), response=error.response)
            raise
        except Exception as error:
            record('gsm-data-off', outcome='failure', error=str(error))
            raise
        record('gsm-data-off', outcome='success', response=acknowledgement)
        diagnostic('after-radio-commands')
        evidence['status'] = 'COMMANDS_COMPLETE'
        record('commands-complete', networkIsolationVerified=False)
    except Exception as error:
        evidence['error'] = str(error)
        record('failure', error=str(error))
        raise
    return evidence


def capture_photo_map(storage):
    photos = json.loads(storage['travel-frame.photos.v1'])
    if not isinstance(photos, list):
        raise RuntimeError('Synthetic photo storage is not a list')
    result = {}
    for photo in photos:
        if not isinstance(photo, dict) or not isinstance(photo.get('id'), str) or photo['id'] in result:
            raise RuntimeError('Synthetic photo storage contains missing or duplicate photo IDs')
        result[photo['id']] = photo
    return result


def capture_project_map(storage):
    projects = json.loads(storage['body-frame.projects.v1'])
    if not isinstance(projects, list):
        raise RuntimeError('Synthetic project storage is not a list')
    result = {}
    for project in projects:
        if not isinstance(project, dict) or not isinstance(project.get('id'), str) or project['id'] in result:
            raise RuntimeError('Synthetic project storage contains missing or duplicate project IDs')
        result[project['id']] = project
    return result


def verify_capture_project_delta(before, after, target_project, photo_id):
    if set(before) != set(after) or target_project not in before:
        raise RuntimeError('Synthetic project set changed during capture')
    for project_id, previous in before.items():
        current = after[project_id]
        if project_id != target_project:
            if current != previous:
                raise RuntimeError('Unselected project changed during capture')
            continue
        if current.get('coverPhotoId') != photo_id:
            raise RuntimeError('Selected project cover does not match its saved photo')
        previous_rest = {key: value for key, value in previous.items() if key not in ('coverPhotoId', 'updatedAt')}
        current_rest = {key: value for key, value in current.items() if key not in ('coverPhotoId', 'updatedAt')}
        if current_rest != previous_rest or not isinstance(current.get('updatedAt'), str):
            raise RuntimeError('Selected project metadata changed unexpectedly')


def project_photo_path(photo, app_dir, project_id, preview=False):
    photo_id = photo.get('id', '')
    if (project_id not in (PROJECT, PROJECT_B) or not isinstance(photo_id, str) or
            not re.fullmatch(r'[A-Za-z0-9_-]+', photo_id)):
        raise RuntimeError('Unexpected project or photo ID in synthetic capture')
    folder = 'photo-previews' if preview else 'photos'
    uri_key = 'previewUri' if preview else 'uri'
    relative = f'files/{folder}/{project_id}/photo-{photo_id}.jpg'
    if photo.get('projectId') != project_id or photo.get(uri_key) != f'file://{app_dir}/{relative}':
        raise RuntimeError('Captured photo is not in its selected project private directory')
    return relative


def inspect_project_jpeg(data):
    """Decode the complete synthetic JPEG independently and verify its dimensions."""
    if len(data) < 128 or not data.startswith(b'\xff\xd8') or not data.endswith(b'\xff\xd9'):
        raise RuntimeError('Saved project photo is not a complete JPEG')
    probe = subprocess.run(
        ['ffprobe', '-v', 'error', '-f', 'image2pipe', '-select_streams', 'v:0',
         '-show_entries', 'stream=codec_name,width,height', '-of', 'json', 'pipe:0'],
        input=data, capture_output=True, timeout=30)
    if probe.returncode:
        raise RuntimeError('Saved project JPEG failed ffprobe')
    try:
        streams = json.loads(probe.stdout)['streams']
        if len(streams) != 1 or streams[0].get('codec_name') != 'mjpeg':
            raise ValueError('not a single JPEG stream')
        width, height = int(streams[0]['width']), int(streams[0]['height'])
        if width <= 0 or height <= 0 or width * height > 50_000_000:
            raise ValueError('invalid image dimensions')
    except (ValueError, TypeError, KeyError, IndexError, json.JSONDecodeError) as error:
        raise RuntimeError('Saved project JPEG has invalid dimensions or stream') from error
    decoded = subprocess.run(
        ['ffmpeg', '-v', 'error', '-xerror', '-err_detect', 'explode', '-f', 'image2pipe',
         '-i', 'pipe:0', '-map', '0:v:0', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'],
        input=data, capture_output=True, timeout=30)
    if decoded.returncode or len(decoded.stdout) != width * height:
        raise RuntimeError('Saved project JPEG failed complete ffmpeg decode')
    return dict(codec='mjpeg', width=width, height=height, decodedFrames=1, fullyDecoded=True)


def project_photo_digest(device, photo, app_dir, project_id, artifact_path=None, preview=False):
    relative = project_photo_path(photo, app_dir, project_id, preview=preview)
    data = device.run('exec-out', 'run-as', PACKAGE, 'cat', relative, binary=True, timeout=30)
    if artifact_path is not None:
        artifact_path.write_bytes(data)
    evidence = dict(sha256=hashlib.sha256(data).hexdigest(), bytes=len(data),
                    decode=inspect_project_jpeg(data))
    if artifact_path is not None:
        evidence['artifact'] = artifact_path.name
    return evidence


def verify_capture_delta(before, after, target_project, sequence, app_dir):
    if set(before) - set(after):
        raise RuntimeError('A previous synthetic photo disappeared during capture')
    for photo_id, photo in before.items():
        if photo != after[photo_id]:
            raise RuntimeError('A previous synthetic photo was changed during capture')
    added = set(after) - set(before)
    if len(added) != 1:
        raise RuntimeError(f'Expected exactly one new photo, found {len(added)}')
    photo = after[next(iter(added))]
    if photo.get('projectId') != target_project or photo.get('sequence') != sequence:
        raise RuntimeError('New photo belongs to the wrong project or has the wrong sequence')
    if photo.get('localFileStatus') != 'available':
        raise RuntimeError('New photo has not completed private-file storage')
    project_photo_path(photo, app_dir, target_project)
    return photo


def wait_for_enabled_shutter(device, seconds=60):
    deadline = time.monotonic() + seconds
    last_error = 'No camera hierarchy observed'
    while time.monotonic() < deadline:
        xml = device.dump()
        try:
            return target_bounds(xml, '사진 촬영', viewport=device.viewport())
        except AdbTransportError:
            raise
        except RuntimeError as error:
            last_error = str(error)
        time.sleep(1)
    raise RuntimeError(f'Camera shutter did not become enabled: {last_error}')


def wait_for_capture_delta(device, before, before_projects, target_project, sequence, app_dir, seconds=90):
    deadline = time.monotonic() + seconds
    last_error = 'Photo storage was not observed'
    while time.monotonic() < deadline:
        storage = device.storage()
        after = capture_photo_map(storage)
        try:
            photo = verify_capture_delta(before, after, target_project, sequence, app_dir)
            verify_capture_project_delta(before_projects, capture_project_map(storage), target_project, photo['id'])
            return after, photo, storage
        except RuntimeError as error:
            last_error = str(error)
        time.sleep(1)
    raise RuntimeError(f'Project capture was not persisted correctly: {last_error}')


def verify_second_capture_snapshot(device, first_photos, first_projects, first_files, directory, project_id, app_dir):
    """Re-read records and files independently; this does not establish queue completion."""
    time.sleep(1)
    second_storage = device.storage()
    second_photos = capture_photo_map(second_storage)
    second_projects = capture_project_map(second_storage)
    if second_photos != first_photos:
        raise RuntimeError('Photo records changed between storage verification snapshots')
    if second_projects != first_projects:
        raise RuntimeError('Project records changed between storage verification snapshots')
    if second_storage.get('body-frame.last-active-project-id.v1') != project_id:
        raise RuntimeError('Selected project changed between storage verification snapshots')
    if set(second_photos) != set(first_files):
        raise RuntimeError('Photo file evidence is incomplete for the second snapshot')
    result = dict(observedAt=datetime.now(timezone.utc).isoformat(), photos=second_photos,
                  projects=second_projects, files={})
    for photo_id, photo in second_photos.items():
        owner = photo.get('projectId')
        photo_evidence = project_photo_digest(device, photo, app_dir, owner,
            directory / f'{photo_id}-second-{project_id}.jpg')
        preview_evidence = project_photo_digest(device, photo, app_dir, owner,
            directory / f'{photo_id}-preview-second-{project_id}.jpg', preview=True)
        if (photo_evidence['sha256'] != first_files[photo_id]['photo']['sha256'] or
                preview_evidence['sha256'] != first_files[photo_id]['preview']['sha256']):
            raise RuntimeError('Photo or preview changed between storage verification snapshots')
        result['files'][photo_id] = dict(photo=photo_evidence, preview=preview_evidence)
    return result


def validate_project_capture_evidence(evidence, directory, app_dir):
    """Fail closed before advertising the scoped two-project storage verification."""
    decoded_by_hash = {}
    def require(condition, detail):
        if not condition:
            raise RuntimeError('Incomplete project capture evidence: ' + detail)

    def media(item):
        require(isinstance(item, dict), 'missing media evidence')
        digest, name, size, decode = item.get('sha256'), item.get('artifact'), item.get('bytes'), item.get('decode')
        require(isinstance(digest, str) and re.fullmatch(r'[a-f0-9]{64}', digest), 'missing media hash')
        require(isinstance(name, str) and re.fullmatch(r'[A-Za-z0-9_.-]+', name) and name not in ('.', '..'), 'invalid media artifact')
        require(type(size) is int and size >= 128, 'invalid media size')
        require(isinstance(decode, dict) and decode.get('codec') == 'mjpeg' and
                decode.get('fullyDecoded') is True and type(decode.get('decodedFrames')) is int and
                decode['decodedFrames'] == 1 and type(decode.get('width')) is int and decode['width'] > 0 and
                type(decode.get('height')) is int and decode['height'] > 0, 'missing JPEG decoding evidence')
        try:
            data = (directory / name).read_bytes()
        except OSError as error:
            raise RuntimeError('Incomplete project capture evidence: media artifact unavailable') from error
        require(len(data) == size and hashlib.sha256(data).hexdigest() == digest and
                data.startswith(b'\xff\xd8') and data.endswith(b'\xff\xd9'), 'media artifact does not match its hash')
        if digest not in decoded_by_hash:
            decoded_by_hash[digest] = inspect_project_jpeg(data)
        require(decoded_by_hash[digest] == decode, 'JPEG decoding evidence does not match the artifact')
        return digest

    def timestamp(value):
        require(isinstance(value, str), 'missing snapshot timestamp')
        try:
            parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
        except ValueError as error:
            raise RuntimeError('Incomplete project capture evidence: invalid snapshot timestamp') from error
        require(parsed.tzinfo is not None, 'snapshot timestamp has no timezone')
        return parsed

    require(isinstance(evidence, dict), 'missing result')
    require(evidence.get('status') == 'partial' and evidence.get('syntheticData') is True and
            evidence.get('appOnly') is True and evidence.get('appStorageVerified') is True and
            evidence.get('originalPhotosUnchanged') is True and evidence.get('queueCompletionVerified') is False and
            evidence.get('deviceAlbumVerified') is False and evidence.get('physicalDeviceVerified') is False,
            'invalid scope or verification state')
    originals = evidence.get('originalPhotosBefore')
    original_ids = {f'qa-demo-photo-{index}' for index in (1, 2, 3)}
    require(isinstance(originals, dict) and set(originals) == original_ids, 'missing original photos')
    original_hashes = {}
    original_records = {}
    for index in (1, 2, 3):
        photo_id = f'qa-demo-photo-{index}'
        item = originals[photo_id]
        require(isinstance(item, dict) and isinstance(item.get('record'), dict), 'missing original record')
        record = item['record']
        require(record.get('id') == photo_id and record.get('projectId') == PROJECT and
                type(record.get('sequence')) is int and record['sequence'] == index and
                record.get('localFileStatus') == 'available', 'invalid original record')
        project_photo_path(record, app_dir, PROJECT)
        project_photo_path(record, app_dir, PROJECT, preview=True)
        original_records[photo_id] = record
        original_hashes[photo_id] = (media(item.get('photo')), media(item.get('preview')))

    previous_projects = evidence.get('projectsBefore')
    require(isinstance(previous_projects, dict) and set(previous_projects) == {PROJECT, PROJECT_B} and
            all(isinstance(value, dict) for value in previous_projects.values()) and
            previous_projects[PROJECT].get('id') == PROJECT and previous_projects[PROJECT].get('name') == PROJECT_A_NAME and
            previous_projects[PROJECT_B].get('id') == PROJECT_B and previous_projects[PROJECT_B].get('name') == PROJECT_B_NAME,
            'invalid initial project records')
    steps = evidence.get('steps')
    require(isinstance(steps, list) and len(steps) == 2, 'expected two project steps')
    previous_new = None
    for step, (target, name, sequence) in zip(steps, ((PROJECT_B, PROJECT_B_NAME, 1), (PROJECT, PROJECT_A_NAME, 4))):
        require(isinstance(step, dict) and step.get('projectId') == target and type(step.get('sequence')) is int and
                step['sequence'] == sequence and step.get('savedAndVerified') is True and
                step.get('queueCompletionVerified') is False, 'wrong or incomplete project step')
        for key, label in (('cardAction', f'{name} 프로젝트 촬영'), ('shutterAction', '사진 촬영')):
            action = step.get(key)
            require(isinstance(action, dict) and action.get('label') == label and
                    action.get('method') == 'AccessibilityNodeInfo.ACTION_CLICK' and
                    type(action.get('nativeActionCount')) is int and action['nativeActionCount'] == 1,
                    'missing native click evidence')
        photos, projects, saved = step.get('photosAfter'), step.get('projectsAfter'), step.get('savedPhoto')
        require(isinstance(photos, dict) and isinstance(projects, dict) and set(projects) == {PROJECT, PROJECT_B} and
                all(isinstance(value, dict) for value in projects.values()) and isinstance(saved, dict), 'missing first snapshot')
        photo_id = saved.get('id')
        require(isinstance(photo_id, str) and photo_id not in original_ids and
                (previous_new is None or photo_id != previous_new['record']['id']) and
                saved.get('projectId') == target and type(saved.get('sequence')) is int and
                saved['sequence'] == sequence and saved.get('localFileStatus') == 'available', 'invalid saved photo')
        project_photo_path(saved, app_dir, target)
        project_photo_path(saved, app_dir, target, preview=True)
        expected_ids = original_ids | {photo_id} | ({previous_new['record']['id']} if previous_new else set())
        require(set(photos) == expected_ids and photos.get(photo_id) == saved, 'wrong first snapshot photo records')
        verify_capture_project_delta(previous_projects, projects, target, photo_id)
        new_hashes = (media(step.get('savedPhotoDigest')), media(step.get('savedPreviewDigest')))
        second = step.get('secondSnapshot')
        require(isinstance(second, dict) and second.get('photos') == photos and second.get('projects') == projects,
                'missing or inconsistent second snapshot records')
        require(timestamp(second.get('observedAt')) >= timestamp(step.get('firstSnapshotAt')), 'snapshot order is invalid')
        files = second.get('files')
        require(isinstance(files, dict) and set(files) == expected_ids, 'missing second snapshot files')
        require(isinstance(files[photo_id], dict) and
                (media(files[photo_id].get('photo')), media(files[photo_id].get('preview'))) == new_hashes,
                'saved photo differs between snapshots')
        after_originals = step.get('originalPhotosAfter')
        require(isinstance(after_originals, dict) and set(after_originals) == original_ids, 'missing original after records')
        for original_id in original_ids:
            item, second_file = after_originals[original_id], files[original_id]
            require(isinstance(item, dict) and item.get('record') == original_records[original_id] and
                    photos.get(original_id) == original_records[original_id] and isinstance(second_file, dict),
                    'original record changed')
            require((media(item.get('photo')), media(item.get('preview'))) == original_hashes[original_id] and
                    (media(second_file.get('photo')), media(second_file.get('preview'))) == original_hashes[original_id],
                    'original photo or preview changed')
        if previous_new:
            b_after = step.get('projectBAfter')
            b_id = previous_new['record']['id']
            require(isinstance(b_after, dict) and b_after.get('record') == previous_new['record'] and
                    photos.get(b_id) == previous_new['record'] and isinstance(files[b_id], dict), 'project B record changed')
            require((media(b_after.get('photo')), media(b_after.get('preview'))) == previous_new['hashes'] and
                    (media(files[b_id].get('photo')), media(files[b_id].get('preview'))) == previous_new['hashes'],
                    'project B photo or preview changed')
        previous_new = dict(record=saved, hashes=new_hashes) if target == PROJECT_B else previous_new
        previous_projects = projects


def project_card_capture(device, app_dir, directory):
    """Use actual card and shutter controls; prove two saved files and original integrity."""
    progress = dict(status='running', syntheticData=True, appOnly=True, steps=[],
                    appStorageVerified=False, queueCompletionVerified=False,
                    deviceAlbumVerified=False, physicalDeviceVerified=False,
                    limitations=['Integrity is verified only at the two recorded observation times; later changes are unverified',
                                 'Save queue completion is unverified', 'Device album and physical camera are unverified'])
    evidence_path = directory / 'project-card-capture-evidence.json'

    def save_progress():
        evidence_path.write_text(json.dumps(progress, indent=2, ensure_ascii=False), encoding='utf-8')

    try:
        initial = device.storage()
        before_projects = capture_project_map(initial)
        if (set(before_projects) != {PROJECT, PROJECT_B} or
                before_projects[PROJECT].get('name') != PROJECT_A_NAME or
                before_projects[PROJECT_B].get('name') != PROJECT_B_NAME or
                any(project.get('saveMode') is not None for project in before_projects.values())):
            raise RuntimeError('Expected exactly the two synthetic projects')
        progress['projectsBefore'] = before_projects
        settings = json.loads(initial['travel-frame.settings.v1'])
        if (settings.get('cameraSaveScope') != 'app' or settings.get('storageMode') != 'local_only' or
                settings.get('cloudBackupEnabled') is not False):
            raise RuntimeError('Synthetic capture must use app-only local storage')
        before = capture_photo_map(initial)
        if set(before) != {f'qa-demo-photo-{index}' for index in (1, 2, 3)}:
            raise RuntimeError('Synthetic project A must start with exactly three original photos')
        if any(before[f'qa-demo-photo-{index}'].get('sequence') != index for index in (1, 2, 3)):
            raise RuntimeError('Synthetic project A original photo sequences do not match')
        original_evidence = {}
        for photo_id, photo in before.items():
            original_evidence[photo_id] = dict(
                record=photo,
                photo=project_photo_digest(device, photo, app_dir, PROJECT,
                    directory / f'{photo_id}-before.jpg'),
                preview=project_photo_digest(device, photo, app_dir, PROJECT,
                    directory / f'{photo_id}-preview-before.jpg', preview=True))
        progress['originalPhotosBefore'] = original_evidence
        save_progress()
        for target, name, sequence in ((PROJECT_B, PROJECT_B_NAME, 1), (PROJECT, PROJECT_A_NAME, 4)):
            if target == PROJECT:
                # Keep the previous save job alive; do not force-stop the app.
                device.open('studio', restart=False)
            device.ready(['내 프로젝트'])
            step = dict(projectId=target, sequence=sequence)
            progress['steps'].append(step)
            selection_dir = directory / f'{target}-selection'
            selection_dir.mkdir(exist_ok=True)
            step['selectionEvidenceDirectory'] = selection_dir.name
            device.capture_directory = selection_dir
            device.search_diagnostics = []
            try:
                step['cardAction'] = device.activate(f'{name} 프로젝트 촬영', search='below')
            finally:
                step['searchDiagnostics'] = list(device.search_diagnostics)
                device.capture_directory = directory
                device.search_diagnostics = []
                save_progress()
            device.ready(['프로젝트 선택', '사진 촬영'])
            if device.storage().get('body-frame.last-active-project-id.v1') != target:
                raise RuntimeError('The clicked card did not persist the selected project')
            wait_for_enabled_shutter(device)
            step['shutterAction'] = device.activate('사진 촬영')
            save_progress()
            message = f'{sequence}번째 사진을 저장했습니다.'
            first_xml = device.dump()
            step['saveMessageObserved'] = any(message in value for value in ui_strings(first_xml))
            after, photo, after_storage = wait_for_capture_delta(device, before, before_projects, target, sequence, app_dir)
            step['firstSnapshotAt'] = datetime.now(timezone.utc).isoformat()
            after_projects = capture_project_map(after_storage)
            verify_capture_project_delta(before_projects, after_projects, target, photo['id'])
            step['projectsAfter'] = after_projects
            step['photosAfter'] = after
            if not step['saveMessageObserved']:
                step['saveMessageObserved'] = any(message in value for value in ui_strings(device.dump()))
            step['saveCallbackObserved'] = step['saveMessageObserved']
            step['queueCompletionVerified'] = False
            step['savedPhoto'] = photo
            step['savedPhotoDigest'] = project_photo_digest(device, photo, app_dir, target,
                directory / f'{target}-captured.jpg')
            step['savedPreviewDigest'] = project_photo_digest(device, photo, app_dir, target,
                directory / f'{target}-captured-preview.jpg', preview=True)
            first_files = {photo['id']: dict(photo=step['savedPhotoDigest'], preview=step['savedPreviewDigest'])}
            step['originalPhotosAfter'] = {}
            for photo_id, original in original_evidence.items():
                current = dict(
                    record=after[photo_id],
                    photo=project_photo_digest(device, after[photo_id], app_dir, PROJECT,
                        directory / f'{photo_id}-after-{target}.jpg'),
                    preview=project_photo_digest(device, after[photo_id], app_dir, PROJECT,
                        directory / f'{photo_id}-preview-after-{target}.jpg', preview=True))
                step['originalPhotosAfter'][photo_id] = current
                first_files[photo_id] = dict(photo=current['photo'], preview=current['preview'])
                if (current['record'] != original['record'] or
                        current['photo']['sha256'] != original['photo']['sha256'] or
                        current['preview']['sha256'] != original['preview']['sha256']):
                    raise RuntimeError('An original project A photo changed during capture')
            if target == PROJECT:
                previous_step = progress['steps'][0]
                b_photo = after[previous_step['savedPhoto']['id']]
                b_evidence = dict(
                    record=b_photo,
                    photo=project_photo_digest(device, b_photo, app_dir, PROJECT_B,
                        directory / 'project-b-after-a.jpg'),
                    preview=project_photo_digest(device, b_photo, app_dir, PROJECT_B,
                        directory / 'project-b-preview-after-a.jpg', preview=True))
                step['projectBAfter'] = b_evidence
                first_files[b_photo['id']] = dict(photo=b_evidence['photo'], preview=b_evidence['preview'])
                if (b_evidence['record'] != previous_step['savedPhoto'] or
                        b_evidence['photo']['sha256'] != previous_step['savedPhotoDigest']['sha256'] or
                        b_evidence['preview']['sha256'] != previous_step['savedPreviewDigest']['sha256']):
                    raise RuntimeError('Project B saved photo changed during project A capture')
            step['secondSnapshot'] = verify_second_capture_snapshot(
                device, after, after_projects, first_files, directory, target, app_dir)
            step['savedAndVerified'] = True
            before = after
            before_projects = after_projects
            save_progress()
        progress.update(status='partial', appStorageVerified=True, originalPhotosUnchanged=True)
        save_progress()
        return progress
    except Exception as error:
        progress.update(status='failed', error=str(error))
        save_progress()
        raise




def replace_focused_input(device,value):
    """Replace the whole 40-character project field, then verify native exact text."""
    def focused_value(xml):
        for node in ET.fromstring(xml).iter('node'):
            if node.get('class')=='android.widget.EditText' and node.get('focused')=='true':
                if node.get('content-desc') not in (None, '', '프로젝트 이름'):
                    raise RuntimeError('Expected project EditText is not focused')
                return node.get('text','')
        return None
    # The IME and accessibility focus can arrive on different frames.
    # Wait for focus before editing. After typing, only re-read, never replay keys.
    for attempt in range(4):
        if focused_value(device.dump()) is not None: break
        if attempt < 3: time.sleep(.25)
    else:
        raise RuntimeError('Expected project EditText is not focused')
    device.shell('input','keyevent','KEYCODE_MOVE_END')
    device.shell('input','keyevent',*(['KEYCODE_DEL']*40))
    # A single long key burst can expire in InputDispatcher on slower emulators.
    # Generate fresh events for each part without ever replaying a partial edit.
    for start in range(0, len(value), 4):
        device.shell('input', 'text', value[start:start + 4])
    for attempt in range(3):
        actual=focused_value(device.dump())
        if actual is not None and actual==value:return dict(inputExactlySet=True,value=value)
        if attempt<2:time.sleep(.2)
    if actual is None: raise RuntimeError('Expected project EditText is not focused')
    raise RuntimeError(f'Project input did not exactly match the requested synthetic name: {actual!r}')


def open_project_reminder(device):
    # The Stage 10 project layout keeps reminder settings under the dedicated statistics tab.
    device.ready(['QA 데모', '기록'])
    device.tap('통계')
    device.ready(['기록 달성률', '촬영 알림'])
    device.tap('프로젝트 촬영 알림 설정', search='below')


def creation_keyboard(device):
    device.ready(['내 프로젝트'])
    device.shell('settings', 'put', 'secure', 'show_ime_with_hard_keyboard', '1')
    device.open_control('새 프로젝트 만들기',['프로젝트 이름','목표 기록 수'])
    xml = device.ready(['프로젝트 이름', '목표 기록 수'])
    for node in ET.fromstring(xml).iter('node'):
        if node.get('class') == 'android.widget.EditText':
            x1, y1, x2, y2 = map(int, re.findall(r'\d+', node.get('bounds', '')))
            device.shell('input', 'tap', (x1+x2)//2, (y1+y2)//2)
            time.sleep(2)
            evidence=replace_focused_input(device,'QA_keyboard_large_font')
            state = device.shell('dumpsys', 'input_method')
            if not re.search(r'(?:mInputShown|isInputViewShown|mIsInputViewShown)=true', state):
                raise RuntimeError('Project input focus did not show the native keyboard')
            return dict(evidence,keyboardShown=True)
    raise RuntimeError('Project name input not found')


def onboarding_welcome(device):
    device.ready(['기준 사진 표시'])
    device.tap('사용 가이드', match='summary', search='below')
    device.ready(['첫 사진을 남겨 보세요'])
    device.find_control('다음')  # Verify the pinned guide footer is reachable at large text sizes.


def onboarding_scrolled(device):
    onboarding_welcome(device)
    device.tap('다음')
    device.ready(['프로젝트별 기록'])
    device.find_control('다음')  # Verify the footer is reachable without advancing the step.


def private_video_parts(uri, app_dir):
    roots = (f'/data/data/{PACKAGE}', f'/data/user/0/{PACKAGE}')
    if app_dir not in roots or not isinstance(uri, str):
        raise ValueError('Exported video must use the disposable app private directory')
    for root in roots:
        prefix = 'file://' + root + '/files/made-videos/'
        if uri.startswith(prefix):
            name = uri[len(prefix):]
            # A raw plain filename excludes authorities, escapes and traversal.
            if re.fullmatch(r'[A-Za-z0-9_-]+\.mp4', name):
                return root, name
            break
    raise ValueError('Exported video URI is not a safe app-private MP4')


def collect_private_video_metadata(device, uri_root, app_dir, name, uid, sdk, evidence):
    """Collect bounded metadata for the synthetic fixture; never authorize a read."""
    diagnostic = dict(status='collecting', authorizesRead=False, appUid=uid, entries=[])
    evidence['metadataDiagnostic'] = diagnostic
    entries = diagnostic['entries']
    format_arg = '%d:%i:%f:%u:%h:%s'
    try:
        # Recheck every safety precondition here, even if called independently.
        if private_video_parts('file://' + uri_root + '/files/made-videos/' + name, app_dir) != (uri_root, name):
            raise ValueError('Unexpected diagnostic path')
        if device.shell('getprop', 'ro.kernel.qemu').strip() != '1':
            diagnostic.update(status='skipped', error='Disposable emulator could not be verified')
            return
        if device.shell('getprop', 'ro.build.version.sdk').strip() != str(sdk) or not isinstance(sdk, int) or sdk < 26:
            diagnostic.update(status='skipped', error='Actual Android SDK could not be verified')
            return
        if (device.shell('run-as', PACKAGE, 'id', '-u').strip() != str(uid)
                or not isinstance(uid, int) or not 10000 <= uid <= 19999):
            diagnostic.update(status='skipped', error='Actual run-as app UID could not be verified')
            return
        for scope, root in (('uri', uri_root), ('app', app_dir), ('relative', '.')):
            components = [('root', root), ('files', root + '/files'),
                          ('videos', root + '/files/made-videos'),
                          ('file', root + '/files/made-videos/' + name)]
            parent_safe = True
            for component, path in components:
                ls_entry = dict(scope=scope, component=component, operation='ls', path=path)
                entries.append(ls_entry)
                if not parent_safe:
                    ls_entry.update(status='skipped', reason='unverified or unsafe parent')
                    continue
                try:
                    output = device.shell('run-as', PACKAGE, 'ls', '-ld', path)
                    lines = output.splitlines()
                    mode = re.match(r'^[dl-][rwxSTst-]{9}[.+]?\s+', lines[0]) if len(lines) == 1 else None
                    if not mode:
                        ls_entry.update(status='error', error='unrecognized ls metadata')
                        parent_safe = False
                        continue
                    # A symlink target is not an allowed path to print or follow.
                    if lines[0][0] == 'l':
                        output = lines[0].split(' -> ', 1)[0] + ' -> [redacted]'
                    ls_entry.update(status='ok', output=output)
                except AdbTransportError as error:
                    ls_entry.update(status='error', error=str(error))
                    raise
                except Exception as error:
                    ls_entry.update(status='error', error=str(error))
                    parent_safe = False
                    continue
                expected_type = '-' if component == 'file' else 'd'
                if not mode or lines[0][0] != expected_type:
                    ls_entry['reason'] = 'unverified type or symbolic link; not followed'
                    parent_safe = False
                    continue
                stat_path = path if component == 'file' else path + '/.'
                stat_entry = dict(scope=scope, component=component, operation='stat', path=stat_path)
                entries.append(stat_entry)
                try:
                    output = device.shell('run-as', PACKAGE, 'stat', '-c', format_arg, stat_path).strip()
                    if not re.fullmatch(r'[0-9]+:[0-9]+:[0-9a-fA-F]+:[0-9]+:[0-9]+:[0-9]+', output):
                        stat_entry.update(status='error', error='unrecognized stat metadata')
                        parent_safe = False
                    else:
                        stat_entry.update(status='ok', output=output)
                except AdbTransportError as error:
                    stat_entry.update(status='error', error=str(error))
                    raise
                except Exception as error:
                    stat_entry.update(status='error', error=str(error))
                    parent_safe = False
        final_uid = device.shell('run-as', PACKAGE, 'id', '-u').strip()
        diagnostic['finalUid'] = final_uid
        if final_uid != str(uid):
            diagnostic.update(status='interrupted', error='run-as UID changed or could not be confirmed')
            diagnostic['fdEvidence'] = dict(status='skipped', authorizesRead=False, reason='UID not confirmed')
        elif any(entry['status'] != 'ok' or entry.get('reason') for entry in entries):
            diagnostic['status'] = 'incomplete'
            diagnostic['fdEvidence'] = dict(status='skipped', authorizesRead=False, reason='metadata incomplete or unsafe')
        else:
            diagnostic['status'] = 'completed'
            collect_private_video_fd_metadata(device, uri_root, app_dir, name, uid, sdk, diagnostic)
    except Exception as error:
        diagnostic.update(status='interrupted', error=str(error))


def collect_private_video_fd_metadata(device, uri_root, app_dir, name, uid, sdk, diagnostic):
    """Open two fixture paths without reading bytes; collect FD metadata only."""
    fd = dict(status='pending', authorizesRead=False,
              statSemantics='stat -L requested; tool support and FD behavior require device verification')
    diagnostic['fdEvidence'] = fd
    entries = diagnostic['entries']
    try:
        if private_video_parts('file://' + uri_root + '/files/made-videos/' + name, app_dir) != (uri_root, name):
            raise ValueError('Unexpected diagnostic path')
        if (device.shell('getprop', 'ro.kernel.qemu').strip() != '1'
                or device.shell('getprop', 'ro.build.version.sdk').strip() != str(sdk)
                or not isinstance(sdk, int) or sdk < 26
                or device.shell('run-as', PACKAGE, 'id', '-u').strip() != str(uid)
                or not isinstance(uid, int) or not 10000 <= uid <= 19999):
            fd.update(status='skipped', reason='emulator, SDK or app UID not verified')
            diagnostic['status'] = 'incomplete'
            return
    except Exception:
        fd.update(status='skipped', reason='diagnostic safety precondition failed')
        diagnostic['status'] = 'incomplete'
        return
    # A mismatch already provides sufficient diagnostic evidence; do not open.
    for component in ('root', 'files', 'videos', 'file'):
        modes = [entry for entry in entries if entry['component'] == component and entry['operation'] == 'ls']
        rows = [entry['output'].split(':') for entry in entries
                if entry['component'] == component and entry['operation'] == 'stat' and entry['status'] == 'ok']
        expected_type = '-' if component == 'file' else 'd'
        expected_mode = 0o100000 if component == 'file' else 0o040000
        if (len(modes) != 3 or any(entry['status'] != 'ok' or entry.get('reason')
                                  or not entry.get('output', '').startswith(expected_type) for entry in modes)
                or len(rows) != 3 or len({(row[0], row[1]) for row in rows}) != 1
                or any(row[3] != str(uid) or (int(row[2], 16) & 0o170000) != expected_mode
                       or (component == 'file' and row[4] != '1') for row in rows)):
            fd.update(status='skipped', reason='path identity or owner mismatch')
            diagnostic['status'] = 'incomplete'
            return

    if sdk in SAME_FD_VIDEO_SDKS:
        # Fixed synthetic bytes only: this does not open or read any app file.
        probe = dict(status='checking', authorizesRead=False)
        diagnostic['adbShellProbe'] = probe
        expected_stdout = b'BF\x00\n\r\xff'
        expected_stderr = b'BF_QA_STDERR\n'
        payload = r"printf 'BF\000\012\015\377'; printf 'BF_QA_STDERR\n' >&2; exit 37"
        try:
            prefix = device.prefix
            if not isinstance(prefix, list) or not (prefix == ['adb'] or
                    (len(prefix) == 3 and prefix[:2] == ['adb', '-s'] and isinstance(prefix[2], str) and prefix[2])):
                raise ValueError('ADB target is not verified')
            process = subprocess.run([*prefix, 'shell', '-T', shlex.join(['sh', '-c', payload])],
                                     stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=10)
            probe.update(binaryStdout=process.stdout == expected_stdout,
                         stderrSeparated=(process.stderr == expected_stderr and expected_stderr not in process.stdout),
                         exitCodePreserved=process.returncode == 37,
                         stdoutBytes=len(process.stdout), stderrBytes=len(process.stderr),
                         observedExitCode=process.returncode)
            probe['status'] = ('verified' if all(probe[key] for key in
                               ('binaryStdout', 'stderrSeparated', 'exitCodePreserved')) else 'unverified')
        except Exception:
            probe.update(status='unverified', binaryStdout=False, stderrSeparated=False,
                         exitCodePreserved=False, error='ADB synthetic probe failed')
        if probe['status'] != 'verified':
            fd.update(status='skipped', reason='ADB binary transport not verified')
            diagnostic['status'] = 'incomplete'
            return

    uri_path = uri_root + '/files/made-videos/' + name
    relative = './files/made-videos/' + name
    # The shell source is constant; only separately quoted positional arguments
    # carry validated paths. Neither redirection reads or prints file content.
    source = ("id -u || exit 70\n"
              "exec 3<\"$1\" || exit 71\n"
              "exec 4<\"$2\" || exit 72\n"
              "readlink \"/proc/$$/fd/3\"; printf 'BF_parent3Link:%s\\n' \"$?\"\n"
              "readlink \"/proc/$$/fd/4\"; printf 'BF_parent4Link:%s\\n' \"$?\"\n"
              "stat -L -c '%d:%i' \"/proc/$$/fd/3\"; printf 'BF_parent3Stat:%s\\n' \"$?\"\n"
              "stat -L -c '%d:%i' \"/proc/$$/fd/4\"; printf 'BF_parent4Stat:%s\\n' \"$?\"\n"
              "readlink /proc/self/fd/0 <&3; printf 'BF_stdin3Link:%s\\n' \"$?\"\n"
              "readlink /proc/self/fd/0 <&4; printf 'BF_stdin4Link:%s\\n' \"$?\"\n"
              "stat -L -c '%d:%i' /proc/self/fd/0 <&3; printf 'BF_stdin3Stat:%s\\n' \"$?\"\n"
              "stat -L -c '%d:%i' /proc/self/fd/0 <&4; printf 'BF_stdin4Stat:%s\\n' \"$?\"")
    try:
        output = device.shell('run-as', PACKAGE, 'sh', '-c', source,
                              'qa-fd-diagnostic', uri_path, relative, timeout=10)
        lines = output.splitlines()
        allowed = {f'/data/data/{PACKAGE}/files/made-videos/{name}',
                   f'/data/user/0/{PACKAGE}/files/made-videos/{name}'}
        labels = ('parent3Link', 'parent4Link', 'parent3Stat', 'parent4Stat',
                  'stdin3Link', 'stdin4Link', 'stdin3Stat', 'stdin4Stat')
        if not lines or lines[0] != str(uid):
            raise ValueError('FD process UID is unverified')
        results, pending = {}, []
        for line in lines[1:]:
            marker = re.fullmatch(r'BF_([A-Za-z0-9]+):([0-9]+)', line)
            if not marker:
                pending.append(line)
                continue
            label, code = marker[1], int(marker[2])
            if len(results) >= len(labels) or label != labels[len(results)]:
                raise ValueError('Unexpected FD output markers')
            if code:
                results[label] = dict(status='error', exitCode=code)
            elif len(pending) == 1 and ((label.endswith('Link') and pending[0] in allowed) or
                                        (label.endswith('Stat') and re.fullmatch(r'[0-9]+:[0-9]+', pending[0]))):
                results[label] = dict(status='ok', value=pending[0])
            else:
                results[label] = dict(status='error', error='Unverified output omitted')
            pending = []
        if len(results) != len(labels) or pending:
            raise ValueError('Incomplete FD output')
        fd['results'] = results
        if any(item['status'] != 'ok' for item in results.values()):
            fd['status'] = 'incomplete'
            diagnostic['status'] = 'incomplete'
        else:
            fd['status'] = 'observed'
    except Exception as error:
        # Error output may contain a resolved external path; do not log it.
        match = re.search(r'\bexited (\d+)\b', str(error))
        fd.update(status='incomplete', error='FD metadata command failed')
        if match: fd['exitCode'] = int(match.group(1))
        diagnostic['status'] = 'incomplete'


def print_video_path_evidence(evidence):
    if evidence.get('pathSyntaxValidated') is not True:
        return
    try:
        private_video_parts(evidence.get('persistedVideoUri'), evidence.get('appPrivateDirectory'))
    except ValueError:
        return
    print('videoPathEvidence: ' + json.dumps(evidence, ensure_ascii=False), flush=True)


def private_video_path(uri, app_dir, device, evidence, *, expected_sdk=None):
    """Prove this synthetic export is in the app's actual private video directory."""
    roots = (f'/data/data/{PACKAGE}', f'/data/user/0/{PACKAGE}')
    allowed_directories = {root + '/files/made-videos' for root in roots}
    evidence.update(status='checking')
    try:
        uri_root, name = private_video_parts(uri, app_dir)
        uri_directory = uri_root + '/files/made-videos'
        app_directory = app_dir + '/files/made-videos'
        evidence.update(pathSyntaxValidated=True, appPrivateDirectory=app_dir, persistedVideoUri=uri,
                        uriVideoDirectory=uri_directory, appVideoDirectory=app_directory)
        sdk_text = device.shell('getprop', 'ro.build.version.sdk').strip()
        if not re.fullmatch(r'[1-9][0-9]{0,2}', sdk_text) or int(sdk_text) < 26:
            raise RuntimeError('Actual Android SDK could not be verified')
        sdk = int(sdk_text)
        if expected_sdk is not None and sdk != expected_sdk:
            raise RuntimeError('Android SDK changed during video path verification')
        evidence['androidSdk'] = sdk
        uid_text = device.shell('run-as', PACKAGE, 'id', '-u').strip()
        if not re.fullmatch(r'[0-9]+', uid_text) or not 10000 <= int(uid_text) <= 19999:
            raise RuntimeError('Actual run-as app UID could not be verified')
        uid = int(uid_text)
        evidence['appUid'] = uid
        if sdk in SAME_FD_VIDEO_SDKS:
            collect_private_video_metadata(device, uri_root, app_dir, name, uid, sdk, evidence)
            raise RuntimeError(f'API {sdk} video path remains unverified without a same-FD capture')

        def resolve(path):
            try:
                return device.shell('run-as', PACKAGE, 'readlink', '-f', path).strip()
            except AdbTransportError:
                evidence['metadataDiagnostic'] = dict(status='skipped', authorizesRead=False,
                                                       reason='ADB transport disconnected')
                raise
            except Exception:
                collect_private_video_metadata(device, uri_root, app_dir, name, uid, sdk, evidence)
                raise

        uri_real = resolve(uri_directory)
        evidence['uriCanonicalDirectory'] = uri_real
        if uri_directory == app_directory:
            app_real = uri_real
        else:
            app_real = resolve(app_directory)
        evidence['appCanonicalDirectory'] = app_real
        if uri_real not in allowed_directories or uri_real != app_real:
            raise ValueError('Exported video directories are not the same app-private directory')
        file_real = resolve(app_directory + '/' + name)
        evidence['canonicalFile'] = file_real
        if file_real != app_real + '/' + name:
            raise ValueError('Exported video file resolves outside its private directory')
        relative = 'files/made-videos/' + name
        evidence.update(status='verified-exact' if uri_directory == app_directory else 'verified-alias',
                        relativePath=relative)
        return relative
    except Exception as error:
        evidence.update(status='rejected', error=str(error))
        raise


def validate_same_fd_video_capture(data, stderr, returncode, uid, name):
    if (not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9_-]+\.mp4', name)
            or not isinstance(data, bytes) or not isinstance(stderr, bytes) or returncode != 0):
        raise RuntimeError('Same-FD video transfer did not complete safely')
    try:
        if b'\r' in stderr or not stderr.endswith(b'\n'):
            raise ValueError('Invalid marker framing')
        lines = stderr.decode('ascii').splitlines()
        if len(lines) != 2 or not lines[0].startswith('BF_VIDEO_BEGIN|') or not lines[1].startswith('BF_VIDEO_END|'):
            raise ValueError('Missing or extra video markers')
        before = lines[0][len('BF_VIDEO_BEGIN|'):]
        if before != lines[1][len('BF_VIDEO_END|'):]:
            raise ValueError('Video metadata changed during transfer')
        metadata, path3, path4, remote_hash = before.split('|')
        fields = metadata.split(',')
        if len(fields) != 8:
            raise ValueError('Incomplete video metadata')
        dev, inode, mode, owner, links, size, modified, changed = fields
        if (not all(re.fullmatch(r'[0-9]+', item) for item in (dev, inode, owner, links, size))
                or not re.fullmatch(r'8[0-9a-fA-F]{3}', mode)
                or owner != str(uid) or links != '1' or int(inode) <= 0
                or not 0 < int(size) <= SAME_FD_VIDEO_MAX_BYTES
                or not re.fullmatch(r'[0-9 :.+-]+', modified)
                or not re.fullmatch(r'[0-9 :.+-]+', changed)):
            raise ValueError('Unsafe video metadata')
        allowed = {f'/data/data/{PACKAGE}/files/made-videos/{name}',
                   f'/data/user/0/{PACKAGE}/files/made-videos/{name}'}
        if (path3 not in allowed or path4 not in allowed or len(data) != int(size)
                or not re.fullmatch(r'[0-9a-f]{64}', remote_hash)
                or hashlib.sha256(data).hexdigest() != remote_hash):
            raise ValueError('Video path, byte count or SHA-256 mismatch')
        return dict(device=dev, inode=inode, mode=mode, appUid=uid, hardLinks=1,
                    byteCount=len(data), sha256=remote_hash, remoteSha256=remote_hash,
                    fd3Target=path3, fd4Target=path4, modified=modified, changed=changed)
    except (UnicodeError, ValueError, OverflowError) as error:
        raise RuntimeError('Same-FD video transfer evidence is invalid') from error


def capture_adb_output_limited(argv, stdout_limit, stderr_limit, timeout):
    """Bound both pipes while waiting for the exact child ADB process."""
    process = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    buffers = {process.stdout: bytearray(), process.stderr: bytearray()}
    limits = {process.stdout: stdout_limit, process.stderr: stderr_limit}
    pending = set(buffers)
    deadline = time.monotonic() + timeout
    try:
        while pending:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError('Same-FD video transfer timed out')
            ready, _, _ = select.select(list(pending), [], [], min(remaining, 1))
            for stream in ready:
                chunk = os.read(stream.fileno(), min(65536, limits[stream] - len(buffers[stream]) + 1))
                if not chunk:
                    pending.remove(stream)
                    continue
                buffers[stream].extend(chunk)
                if len(buffers[stream]) > limits[stream]:
                    raise RuntimeError('Same-FD video transfer exceeded its output bound')
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError('Same-FD video transfer timed out')
        code = process.wait(timeout=remaining)
        return bytes(buffers[process.stdout]), bytes(buffers[process.stderr]), code
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=5)
        process.stdout.close()
        process.stderr.close()


def read_same_fd_private_video(device, uri, app_dir, video, evidence, sdk):
    uri_root, name = private_video_parts(uri, app_dir)
    evidence.update(status='checking', pathSyntaxValidated=True, appPrivateDirectory=app_dir,
                    persistedVideoUri=uri, uriVideoDirectory=uri_root + '/files/made-videos',
                    appVideoDirectory=app_dir + '/files/made-videos')
    try:
        serial = hosted_emulator_serial(device)
        if (type(sdk) is not int or sdk not in SAME_FD_VIDEO_SDKS
                or device.shell('getprop', 'ro.build.version.sdk', timeout=10).strip() != str(sdk)):
            raise RuntimeError('Same-FD video capture requires the exact Android SDK')
        fixture = getattr(device, 'qa_synthetic_video_fixture', None)
        expected = dict(appDirectory=app_dir, projectId=PROJECT,
                        photoIds=[f'qa-demo-photo-{index}' for index in range(1, 4)])
        if (fixture != expected or not isinstance(video, dict) or video.get('projectId') != PROJECT
                or video.get('photoIds') != expected['photoIds'] or not isinstance(video.get('id'), str)
                or name != video['id'] + '.mp4' or os.environ.get('BODY_FRAME_STORE_DEMO_FIXTURES') == '1'):
            raise RuntimeError('Same-FD video capture requires the exact synthetic fixture and video ID')
        uid_text = device.shell('run-as', PACKAGE, 'id', '-u', timeout=10).strip()
        if not re.fullmatch(r'[0-9]+', uid_text) or not 10000 <= int(uid_text) <= 19999:
            raise RuntimeError('Same-FD video capture cannot verify the app UID')
        uid = int(uid_text)
        if device.shell('run-as', PACKAGE, 'pwd', timeout=10).strip() != app_dir:
            raise RuntimeError('Same-FD video capture cannot verify the app directory')
        prefix = ['adb', '-s', serial, 'shell', '-T']
        probe_source = r"printf 'BF\000\012\015\377'; printf 'BF_QA_STDERR\n' >&2; exit 37"
        probe_out, probe_err, probe_code = capture_adb_output_limited(
            [*prefix, shlex.join(['sh', '-c', probe_source])], 64, 256, 10)
        if (probe_code != 37 or probe_out != b'BF\x00\n\r\xff' or probe_err != b'BF_QA_STDERR\n'):
            raise RuntimeError('Same-FD binary shell transport is unverified')
        evidence['shellTransportVerified'] = True
        if device.shell('am', 'force-stop', PACKAGE, timeout=10).strip():
            raise RuntimeError('Same-FD app force-stop reported unexpected output')

        def require_stopped():
            out, err, code = capture_adb_output_limited([*prefix, shlex.join(['pidof', PACKAGE])], 1024, 1024, 10)
            if code != 1 or out != b'' or err != b'':
                raise RuntimeError('Same-FD app process absence could not be verified')

        require_stopped()
        uri_path = uri_root + '/files/made-videos/' + name
        relative = './files/made-videos/' + name
        source = r'''fail() { printf 'BF_VIDEO_ERROR:%s\n' "$1" >&2; exit 1; }
uri_path=$1; relative=$2; uri_root=$4; app_root=$5; name=$6; max=$7; expected_uid=$3; probe_mode=$8
test "$uri_path" = "$uri_root/files/made-videos/$name" || fail probe_setup
case "$probe_mode" in
  capture|wrong-uid) test "$relative" = "./files/made-videos/$name" || fail probe_setup ;;
  wrong-file) test "$relative" = './files/photos/qa-demo-project/photo-qa-demo-photo-1.jpg' || fail probe_setup ;;
  *) fail probe_setup ;;
esac
test -L /proc/self/fd/0 || fail link_test
test "$(id -u)" = "$expected_uid" || fail uid
test "$(pwd)" = "$app_root" || fail cwd
check_tree() {
  for root in "$uri_root" "$app_root" .; do
    for part in "$root" "$root/files" "$root/files/made-videos"; do
      test ! -L "$part" && test -d "$part" || return 1
    done
    part="$root/files/made-videos/$name"
    test ! -L "$part" && test -f "$part" || return 1
  done
}
check_tree || fail before_tree
if test "$probe_mode" = wrong-file; then
  for part in . ./files ./files/photos ./files/photos/qa-demo-project; do
    test ! -L "$part" && test -d "$part" || fail jpeg_probe_setup
  done
  test ! -L "$relative" && test -f "$relative" || fail jpeg_probe_setup
fi
exec 3<"$1" || fail open3
exec 4<"$2" || fail open4
path3=$(readlink /proc/self/fd/0 <&3 2>/dev/null) || fail link3
path4=$(readlink /proc/self/fd/0 <&4 2>/dev/null) || fail link4
allowed1="/data/data/com.haebi.photoguide/files/made-videos/$name"
allowed2="/data/user/0/com.haebi.photoguide/files/made-videos/$name"
case "$path3" in "$allowed1"|"$allowed2") ;; *) fail path3 ;; esac
case "$path4" in "$allowed1"|"$allowed2") ;; *) fail path4 ;; esac
format='%d,%i,%f,%u,%h,%s,%y,%z'
meta3=$(stat -L -c "$format" /proc/self/fd/0 <&3 2>/dev/null) || fail stat3
meta4=$(stat -L -c "$format" /proc/self/fd/0 <&4 2>/dev/null) || fail stat4
test "$meta3" = "$meta4" || fail mismatch
set -f; old_ifs=$IFS; IFS=,; set -- $meta3; IFS=$old_ifs
test "$#" -eq 8 || fail metadata
dev=$1; inode=$2; mode=$3; owner=$4; links=$5; size=$6
for number in "$dev" "$inode" "$owner" "$links" "$size"; do
  case "$number" in ''|*[!0-9]*) fail number ;; esac
done
case "$inode" in *[1-9]*) ;; *) fail inode ;; esac
case "$mode" in 8[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]) ;; *) fail mode ;; esac
test "$owner" = "$expected_uid" && test "$links" = 1 || fail owner
test "${#size}" -le 8 && test "$size" -gt 0 && test "$size" -le "$max" || fail size
hash_line=$(sha256sum <&4 2>/dev/null) || fail hash
remote_hash=${hash_line%% *}
test "${#remote_hash}" -eq 64 && test "$hash_line" = "$remote_hash  -" || fail hash_format
case "$remote_hash" in *[!0-9a-f]*) fail hash_format ;; esac
meta4_hashed=$(stat -L -c "$format" /proc/self/fd/0 <&4 2>/dev/null) || fail hash_stat
test "$meta4" = "$meta4_hashed" || fail changed_hash_metadata
printf 'BF_VIDEO_BEGIN|%s|%s|%s|%s\n' "$meta3" "$path3" "$path4" "$remote_hash" >&2
chunks=$(( (size + 65535) / 65536 ))
dd bs=65536 count="$chunks" <&3 2>/dev/null || fail stream
check_tree || fail after_tree
path3_after=$(readlink /proc/self/fd/0 <&3 2>/dev/null) || fail after_link3
path4_after=$(readlink /proc/self/fd/0 <&4 2>/dev/null) || fail after_link4
meta3_after=$(stat -L -c "$format" /proc/self/fd/0 <&3 2>/dev/null) || fail after_stat3
meta4_after=$(stat -L -c "$format" /proc/self/fd/0 <&4 2>/dev/null) || fail after_stat4
test "$path3" = "$path3_after" && test "$path4" = "$path4_after" || fail changed_path
test "$meta3" = "$meta3_after" && test "$meta4" = "$meta4_after" || fail changed_metadata
printf 'BF_VIDEO_END|%s|%s|%s|%s\n' "$meta3_after" "$path3_after" "$path4_after" "$remote_hash" >&2'''
        def command_for(relative_path, expected_uid, mode):
            return shlex.join(['run-as', PACKAGE, 'sh', '-c', source, 'qa-video-fd-capture',
                               uri_path, relative_path, expected_uid, uri_root, app_dir, name,
                               str(SAME_FD_VIDEO_MAX_BYTES), mode])

        wrong_uid = str(uid + 1 if uid < 19999 else uid - 1)
        evidence['negativeProbes'] = dict(wrongUid=False, wrongFile=False)
        for key, relative_path, expected_uid, mode, marker in (
            ('wrongUid', relative, wrong_uid, 'wrong-uid', b'BF_VIDEO_ERROR:uid\n'),
            ('wrongFile', './files/photos/qa-demo-project/photo-qa-demo-photo-1.jpg', uid_text,
             'wrong-file', b'BF_VIDEO_ERROR:path4\n'),
        ):
            out, err, code = capture_adb_output_limited(
                [*prefix, command_for(relative_path, expected_uid, mode)], 0, 1024, 10)
            if code != 1 or out != b'' or err != marker:
                raise RuntimeError('Same-FD negative probe failed to block the unsafe read')
            evidence['negativeProbes'][key] = True

        command = command_for(relative, uid_text, 'capture')
        data, stderr, returncode = capture_adb_output_limited([*prefix, command], SAME_FD_VIDEO_MAX_BYTES, 8192, 30)
        if returncode:
            reason = re.search(rb'(?:^|\n)BF_VIDEO_ERROR:([a-z0-9_]+)\n', stderr)
            if reason:
                evidence['captureFailure'] = reason[1].decode('ascii')
        verified = validate_same_fd_video_capture(data, stderr, returncode, uid, name)
        require_stopped()
        evidence.update(status=f'verified-api{sdk}-fd', androidSdk=sdk, appUid=uid, appStopped=True,
                        capture=verified)
        return data
    except Exception as error:
        evidence.update(status='rejected', error=str(error))
        raise


def read_private_video(device, uri, app_dir, evidence, video=None):
    try:
        private_video_parts(uri, app_dir)
        sdk_text = device.shell('getprop', 'ro.build.version.sdk', timeout=10).strip()
        if (not re.fullmatch(r'[1-9][0-9]{0,2}', sdk_text) or int(sdk_text) < 26
                or os.environ.get('EXPECTED_ANDROID_SDK', sdk_text) != sdk_text):
            raise RuntimeError('Actual Android SDK could not be verified')
        sdk = int(sdk_text)
        if sdk in SAME_FD_VIDEO_SDKS:
            return read_same_fd_private_video(device, uri, app_dir, video, evidence, sdk)
        relative = private_video_path(uri, app_dir, device, evidence, expected_sdk=sdk)
        return device.run('exec-out', 'run-as', PACKAGE, 'cat', relative, binary=True)
    except Exception as error:
        evidence.update(status='rejected', error=str(error))
        raise


def validate_video_probe(probe):
    stream = next((stream for stream in probe.get('streams', []) if stream.get('codec_type') == 'video'), None)
    if not stream or stream.get('codec_name') != 'h264':
        raise ValueError('Native recorder did not produce an H.264 video stream')
    if (stream.get('width'), stream.get('height')) != GUEST_VIDEO_SIZE:
        raise ValueError('Native video dimensions do not match the guest 720p 3:4 output')
    duration = float(probe.get('format', {}).get('duration', 0))
    if abs(duration-0.3) > 1/30+0.0001:
        raise ValueError(f'Unexpected duration for three 0.1-second photos: {duration}')
    frames = stream.get('nb_read_frames')
    if frames in (None,'N/A') or int(frames) != 9:
        raise ValueError(f'Expected nine native frames, got {frames}')
    return dict(codec=stream['codec_name'], width=stream['width'], height=stream['height'],
                duration=duration, frames=frames)




def api29_drawn_input_method(window_displays,input_method,windows):
    """Confirm a drawn keyboard for the focused app, never infer a hidden one."""
    def fields(text,name):
        return re.findall(r'(?<!\S)'+re.escape(name)+r'=(\S*)',text)

    # Keep all display and surface evidence inside one WindowState. Adjacent
    # application windows also report isVisible=true, even with a hidden IME.
    blocks=re.findall(r'(?m)^  Window #\d+ (Window\{[^\r\n]* InputMethod\}):\r?\n((?:    [^\n]*(?:\n|$))*)',windows)
    if len(blocks)!=1:return False
    window,body=blocks[0]
    if (not re.fullmatch(r'Window\{[0-9a-f]+ u0 InputMethod\}',window)
            or re.findall(r'(?m)^  mInputMethodWindow=([^\r\n]*)',windows)!=[window]
            or fields(windows,'ty').count('INPUT_METHOD')!=1):return False
    required={'ty':'INPUT_METHOD','mDisplayId':'0','mIsImWindow':'true','mViewVisibility':'0x0',
              'mObscured':'false','mHasSurface':'true','isReadyForDisplay()':'true','mDrawState':'HAS_DRAWN',
              'mLastHidden':'false','isOnScreen':'true','isVisible':'true','shown':'true','alpha':'1.0'}
    if any(fields(body,key)!=[value] for key,value in required.items()):return False
    surfaces=fields(body,'mSurface')
    if (len(surfaces)!=1 or not re.fullmatch(r'Surface\(name=InputMethod\)/@0x[0-9a-f]+',surfaces[0])
            or not re.search(r'(?m)^ +Surface: shown=true ',body)):return False
    focus=re.findall(r'(?m)^  mCurrentFocus=([^\r\n]*)',window_displays)
    if (len(focus)!=1 or not re.fullmatch(r'Window\{[0-9a-f]+ u0 '+re.escape(PACKAGE+'/'+PACKAGE+'.MainActivity')+r'\}',focus[0])
            or re.findall(r'(?m)^  mInputMethodTarget ([^\r\n]*)',windows)!=['in display# 0 '+focus[0]]):return False

    # Match the active IME owner and its current editor, not historic inputs.
    methods=fields(input_method,'mCurMethodId')
    if len(methods)!=1 or not re.fullmatch(r'[\w.]+/[\w.$]+',methods[0]):return False
    if (fields(body,'package')!=[methods[0].split('/')[0]] or set(fields(input_method,'mCurId'))!=set(methods)
            or fields(input_method,'mCurTokenDisplayId')!=['0']):return False
    for key in ('mWindowVisible','mDecorViewVisible','mInputStarted','mInputViewStarted','mIsInputViewShown'):
        if fields(input_method,key)!=['true']:return False
    editors=re.findall(r'(?m)^  mInputEditorInfo:\r?\n((?:    [^\n]*(?:\n|$))*)',input_method)
    if len(editors)!=1 or fields(editors[0],'packageName')!=[PACKAGE]:return False
    types=fields(editors[0],'inputType')
    # The low nibble is the editor's input class. Require TYPE_CLASS_TEXT.
    return len(types)==1 and re.fullmatch(r'0x[0-9a-fA-F]{0,7}1',types[0]) is not None


def actual_ime_visibility(window_displays,input_method,windows='',sdk=None):
    """Use actual window/source status; requested InputShown flags are not evidence."""
    unknown=dict(visible=None,source='unknown-actual-ime-visibility')
    sources=[]
    for line in window_displays.splitlines():
        if (re.search(r'\b(?:mType|type)=ime(?=[\s,}]|$)',line)
                or re.search(r'\bInsetsSource\b.*\btype=ITYPE_IME(?=[\s,}]|$)',line)):
            states=re.findall(r'\b(?:mVisible|visible)=([^,\s}]*)',line)
            if not states and not re.search(r'\bInsetsSource\b',line):continue
            if states not in (['true'],['false']):return unknown
            sources.append(states==['true'])
    if len(set(sources))>1:return unknown
    if sources:return dict(visible=sources[0],source='WindowManager.InsetsSource.ime',sourceStates=sources)
    matches=list(re.finditer(r'\bmImeWindowVis=([^\s]*)',input_method))
    if len(matches)!=len(re.findall(r'\bmImeWindowVis\b',input_method)):return unknown
    if not matches and sdk=='29' and api29_drawn_input_method(window_displays,input_method,windows):
        return dict(visible=True,source='WindowManager.InputMethodWindow',androidSdk=29)
    bits=[];symbolic=False
    for match in matches:
        value=match.group(1)
        # A truncated or separated bitfield must not be mistaken for a complete token.
        if re.match(r'[ \t]*\|',input_method[match.end():]):
            return unknown
        if re.fullmatch(r'(?:0[xX][0-9a-fA-F]+|\d+)',value):
            bits.append(int(value,16 if value.lower().startswith('0x') else 10))
            continue
        tokens=value.split('|')
        if not tokens or len(set(tokens))!=len(tokens) or any(token not in ('Active','Visible') for token in tokens):
            return unknown
        symbolic=True
        bits.append((1 if 'Active' in tokens else 0)|(2 if 'Visible' in tokens else 0))
    if bits and len(set(bits))==1 and (not symbolic or len(bits)==1):
        status=bits[0]
        evidence=dict(visible=bool(status&0x2),source='InputMethodManagerService.mImeWindowVis',statusBits=status)
        if symbolic:evidence['statusEncoding']='symbolic'
        return evidence
    return unknown


def ensure_keyboard_hidden(device):
    observations=[]
    directory=getattr(device,'capture_directory',None)
    folder=Path(directory)/'diagnostics'/'ime-visibility' if directory is not None else None
    if folder:folder.mkdir(parents=True,exist_ok=True)
    def observe(stage):
        displays=device.shell('dumpsys','window','displays')
        windows=device.shell('dumpsys','window','windows')
        method=device.shell('dumpsys','input_method')
        evidence=dict(stage=stage,capturedAt=datetime.now(timezone.utc).isoformat(),**actual_ime_visibility(displays,method))
        if folder:
            for suffix,text in [('window-displays',displays),('window-windows',windows),('input-method',method)]:
                path=folder/f'{stage}-{suffix}.txt';path.write_text(text);evidence[suffix]=str(path.relative_to(directory))
            (folder/f'{stage}.json').write_text(json.dumps(evidence,indent=2))
        observations.append(evidence)
        return evidence
    before=observe('before')
    if before['visible'] is None:raise RuntimeError('Actual IME visibility is unknown; requested InputShown flags cannot authorize a Back action')
    keyboard_was_shown=before['visible']
    if keyboard_was_shown:device.shell('input','keyevent','KEYCODE_BACK')
    deadline=time.monotonic()+8;attempt=0
    while True:
        current=observe(f'after-{attempt:02}');attempt+=1
        if current['visible'] is False:
            return dict(hiddenConfirmed=True,keyboardWasShown=keyboard_was_shown,confirmation=current['source'],observations=observations)
        if time.monotonic()>deadline:raise RuntimeError(f'Actual IME hidden state was not confirmed before submission scrolling: {current}')
        time.sleep(.2)


def record_ime_visibility(device,stage):
    displays=device.shell('dumpsys','window','displays')
    windows=device.shell('dumpsys','window','windows')
    method=device.shell('dumpsys','input_method')
    sdk=None
    if 'mInputMethodWindow=' in windows and 'mImeWindowVis' not in method:
        sdk=device.shell('getprop','ro.build.version.sdk').strip()
    record=dict(stage=stage,capturedAt=datetime.now(timezone.utc).isoformat(),**actual_ime_visibility(displays,method,windows,sdk))
    directory=getattr(device,'capture_directory',None)
    if directory:
        folder=Path(directory)/'diagnostics/ime-visibility';folder.mkdir(parents=True,exist_ok=True)
        for suffix,text in [('window-displays',displays),('window-windows',windows),('input-method',method)]:
            path=folder/f'{stage}-{suffix}.txt';path.write_text(text);record[suffix]=str(path.relative_to(directory))
        (folder/f'{stage}.json').write_text(json.dumps(record,indent=2))
    return record


def creation_submit(device):
    # Continue from the real keyboard screenshot; native SHOW_ON_SCREEN avoids a
    # physical drag (on-drag dismisses IME) or Back-induced resize before CLICK.
    before=record_ime_visibility(device,'submit-keyboard-before')
    if before['visible'] is not True:raise RuntimeError('Actual native keyboard must remain visible before direct submission')
    activation=device.activate('프로젝트 만들기',prequery=False)
    after=record_ime_visibility(device,'submit-keyboard-after')
    device.ready(['QA_keyboard_large_font 프로젝트 열기'])
    projects=json.loads(device.storage().get('body-frame.projects.v1','[]'))
    if len(projects)!=1 or projects[0].get('name')!='QA_keyboard_large_font':
        raise RuntimeError('Large-font keyboard form did not persist the newly created project')
    return dict(projectPersisted=True,project=projects[0],keyboardDismissedForSubmit=False,keyboardVisibleBeforeActivation=True,
                physicalBackActionCount=0,physicalDragActionCount=0,imeVisibilityEvidence=dict(before=before,after=after),submitActivation=activation)


def no_export_side_effects(before, after):
    for key in ['travel-frame.videos.v1','guestWeeklyVideoExportUsage']:
        if before.get(key)!=after.get(key):
            raise ValueError(f'Failed/cancelled export changed persisted video/quota state: {key}')
    return dict(videosUnchanged=True, guestQuotaUnchanged=True)


def wait_export_terminal(device, expected_error=None, seconds=90):
    """Wait for actual terminal evidence; the idle button may still be visible immediately after a tap."""
    deadline=time.monotonic()+seconds
    last_strings=[]
    while time.monotonic()<deadline:
        xml=device.dump();strings=ui_strings(xml)
        last_strings=strings
        running=any('영상 만드는 중' in value for value in strings)
        button=any(value.strip()=='영상 만들기' for value in strings)
        expected_visible=not expected_error or any(
            any(marker in value for marker in expected_error) for value in strings
        )
        if not running and button and expected_visible:
            return strings
        time.sleep(1)
    raise RuntimeError(f'Native export did not show the expected terminal state within {seconds} seconds: {last_strings}')


def set_interval(device, value):
    device.tap('사진 간격',match='summary');device.ready(['사진 간격','적용'])
    device.tap(f'{value}초');device.tap('적용')
    device.ready([f'사진 간격 설정, 현재 {value}초'])



def await_log_marker(device,monitor,evidence,marker,seconds=3):
    """Handshake with the logcat reader before injecting any export action."""
    start=time.monotonic();deadline=start+seconds;next_emit=start;emissions=0
    pattern=re.compile(r'^\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+\s+\d+\s+\d+\s+[VDIWEF]\s+BodyFrameQA\s*:\s*'+re.escape(marker)+r'\s*$',re.MULTILINE)
    while time.monotonic()<deadline:
        now=time.monotonic()
        if now>=next_emit:
            # Re-emit only before the tap so a slow logcat startup cannot lose
            # the sole -T1 sentinel. All copies precede native recording work.
            device.shell('log','-p','i','-t','BodyFrameQA',marker,timeout=max(.1,min(1,deadline-now)))
            emissions+=1;next_emit=time.monotonic()+.4
        if select.select([monitor.stdout],[],[],.05)[0]:
            chunk=os.read(monitor.stdout.fileno(),65536)
            if not chunk:raise RuntimeError('Logcat exited before marker acknowledgement; export was not tapped')
            evidence.extend(chunk)
            if pattern.search(evidence.decode(errors='replace')):
                return dict(markerObserved=True,waitSeconds=round(time.monotonic()-start,3),emissions=emissions)
        if monitor.poll() is not None:raise RuntimeError('Logcat stopped before marker acknowledgement; export was not tapped')
    raise RuntimeError('Logcat marker acknowledgement timed out; export was not tapped')


def begin_monitored_export(device,monitor,evidence,marker,x,y):
    ack=await_log_marker(device,monitor,evidence,marker)
    start=time.monotonic()  # The encoder deadline excludes the reader handshake.
    device.shell('input','tap',x,y)
    return start,ack


def background_during_native_encoder(device, directory):
    """Observe fresh app encoder/session/muxer events before sending HOME."""
    pid=device.shell('pidof',PACKAGE).strip()
    if not re.fullmatch(r'\d+',pid):raise RuntimeError('Cannot identify the running app process')
    x,y=device.find_control('영상 만들기')
    marker='QA_EXPORT_BEGIN_'+uuid.uuid4().hex
    # The shell-PID marker must be observable; filter app PID inside the parser.
    monitor=subprocess.Popen([*device.prefix,'logcat','-b','main','-v','threadtime','-T','1'],stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
    evidence=bytearray();observed=None
    try:
        start,marker_ack=begin_monitored_export(device,monitor,evidence,marker,x,y)
        while time.monotonic()-start<2.5:
            if select.select([monitor.stdout],[],[],.05)[0]:
                chunk=os.read(monitor.stdout.fileno(),65536)
                if not chunk:break
                evidence.extend(chunk)
                observed=fresh_muxer_evidence(evidence.decode(errors='replace'),int(pid),marker)
                if observed:
                    device.shell('input','keyevent','KEYCODE_HOME')
                    background_sent_after=time.monotonic()-start
                    break
        if not observed:raise RuntimeError('No fresh in-flight app encoder/ready/muxer sequence before background deadline; cancellation case not proven')
        (directory/'video-background-home.png').write_bytes(device.run('exec-out','screencap','-p',binary=True))
        (directory/'video-background-home.xml').write_text(device.dump())
        device.shell('am','start','-W','-a','android.intent.action.MAIN','-c','android.intent.category.LAUNCHER','-n',PACKAGE+'/.MainActivity')
        now=device.shell('pidof',PACKAGE).strip()
        if now!=pid:raise RuntimeError('Background recovery restarted the process instead of preserving the native guard')
        strings=wait_export_terminal(device,['영상 만들기가 취소되었습니다'])
        return dict(encoderStartObserved=True,markerAcknowledgement=marker_ack,nativeStartEvidence=observed,backgroundWithinSeconds=round(background_sent_after,3),
                    pidBefore=pid,pidAfter=now,terminalText=strings)
    finally:
        monitor.terminate()
        try:evidence.extend(monitor.communicate(timeout=3)[0] or b'')
        except subprocess.TimeoutExpired:monitor.kill();monitor.communicate()
        (directory/'video-background-codec-log.txt').write_bytes(evidence)


def video_failure_and_background_smoke(device, directory):
    records=[]
    relative=f'files/photos/{PROJECT}/photo-qa-demo-photo-2.jpg'
    device.open('video-create')
    device.ready(['변화 영상 만들기','QA 데모'])
    first_pid=device.shell('pidof',PACKAGE).strip()
    for case in ['missing-original','corrupt-original','background-cancel']:
        result=dict(profile=directory.name,screen='video-'+case,route='video-create',createClicks=0)
        before=device.storage()
        try:
            if case=='missing-original': device.shell('run-as',PACKAGE,'rm',relative)
            elif case=='corrupt-original': device.shell('run-as',PACKAGE,'sh','-c',f'cat > {relative}',data=b'not-a-jpeg-qa-corrupt-original')
            if case=='background-cancel':
                set_interval(device,'1')
                result.update(background_during_native_encoder(device,directory));result['createClicks']=1
            else:
                device.tap('영상 만들기');result['createClicks']=1
                markers=['사진 원본을 확인하지 못했습니다'] if case=='missing-original' else ['사진을 불러오지 못했습니다','사진 표시 시간이 초과되었습니다']
                result['terminalText']=wait_export_terminal(device,markers)
            records.append(capture(device,directory,'video-'+case+'-result','video-create',[],open_route=False))
            result.update(no_export_side_effects(before,device.storage()))
            if device.shell('pidof',PACKAGE).strip()!=first_pid:
                raise RuntimeError('Native failure/cancellation acceptance unexpectedly restarted the app process')
            result['status']='captured'
        except Exception as error:
            result.update(status='failed',error=str(error))
            records.append(capture(device,directory,'video-'+case+'-failure','video-create',[],open_route=False))
        finally:
            # Restore just the task-owned original file; never edit guest quota or RKStorage here.
            device.shell('run-as',PACKAGE,'sh','-c',f'cat > {relative}',data=fixture_jpeg(2))
        (directory/f'video-{case}.json').write_text(json.dumps(result,indent=2,ensure_ascii=False))
        records.append(result)
    # Real UI resets the next export to0.1 seconds; no force-stop/reseed/quota reset.
    try:
        set_interval(device,'0.1')
    except Exception as error:
        records.append(dict(profile=directory.name,screen='video-short-interval-reset',status='failed',error=str(error)))
    return records


def video_smoke(device, directory, restart=True):
    """Perform one real guest export; never retry/alter quota or call paid services."""
    records = []
    result = dict(profile=directory.name, screen='video-native-export', route='video-create',
                  expectedPhotos=3, expectedFrames=9, expectedDuration=0.3, createClicks=0)
    try:
        retry_pid=device.shell('pidof',PACKAGE).strip()
        result.update(retryWithoutForceStop=not restart,pidBeforeRetry=retry_pid)
        device.open('video-create',restart=restart)
        if not restart:
            for _ in range(3):
                if not device.scroll_down(reverse=True):break
        device.ready(['변화 영상 만들기', 'QA 데모'])
        device.tap('영상 만들기')
        result['createClicks'] = 1
        started = time.monotonic()
        while time.monotonic()-started < 180:
            xml = device.dump()
            strings = ui_strings(xml)
            running = any('영상 만드는 중' in value for value in strings)
            if (not running and time.monotonic()-started > 2
                    and any(value.strip() == '영상 만들기' for value in strings)
                    and any('앨범에 저장했습니다.' in value for value in strings)):
                break
            # Permission prompts are not bypassed. Their actual state is retained on timeout.
            time.sleep(2)
        else:
            raise RuntimeError('Native video export did not complete within180seconds')
        result['elapsedSeconds'] = round(time.monotonic()-started, 2)
        completion = capture(device, directory, 'video-export-completion', 'video-create', [], open_route=False)
        records.append(completion)
        strings = completion.get('visibleText', [])
        result['albumSaved'] = any('앨범에 저장했습니다.' in value for value in strings)
        result['appSavedMessage'] = any('영상은 앱에 저장했습니다.' in value for value in strings)
        result['completionText'] = strings
        result['pidAfterExport']=device.shell('pidof',PACKAGE).strip()
        if not restart and result['pidAfterExport']!=retry_pid:
            raise RuntimeError('Final retry changed process identity instead of proving same-process recovery')
        library = capture(device, directory, 'video-library-populated', 'video-library',
                          ['영상 관리', 'QA 데모'])
        records.append(library)
        device.shell('am', 'force-stop', PACKAGE)
        app_dir = device.shell('run-as', PACKAGE, 'pwd').strip()
        with tempfile.TemporaryDirectory() as temporary:
            db_path = Path(temporary) / 'RKStorage'
            db_path.write_bytes(device.run('exec-out', 'run-as', PACKAGE, 'cat', 'databases/RKStorage', binary=True))
            for suffix in ('-wal', '-shm'):
                data = device.run('exec-out', 'run-as', PACKAGE, 'cat', 'databases/RKStorage'+suffix, binary=True, check=False)
                if data:
                    Path(str(db_path)+suffix).write_bytes(data)
            with sqlite3.connect(db_path) as db:
                persisted=dict(db.execute('SELECT key,value FROM catalystLocalStorage'))
            videos=json.loads(persisted.get('travel-frame.videos.v1','[]'))
            quota=json.loads(persisted.get('guestWeeklyVideoExportUsage','{}'))
            if quota.get('count')!=1: raise RuntimeError('Final successful guest export did not consume exactly one quota unit')
            result['guestQuotaAfter']=quota
        if len(videos) != 1 or videos[0].get('photoIds') != [f'qa-demo-photo-{index}' for index in range(1, 4)]:
            raise RuntimeError('Native export did not persist exactly one video with all three fixture photo identities')
        video = videos[0]
        # Keep the synthetic fixture's paths when the containment check fails.
        # The raw URI is evidence only; it never authorizes a filesystem read.
        result['videoPathEvidence'] = {}
        records.append(capture(device, directory, 'video-detail', 'video/' + video['id'], ['QA 데모']))
        device.shell('am', 'force-stop', PACKAGE)
        data = read_private_video(device, video['uri'], app_dir, result['videoPathEvidence'], video)
        if len(data) < 32 or b'ftyp' not in data[:32]:
            raise RuntimeError('Persisted export is not an MP4 file')
        path = directory / 'native-video-smoke.mp4'
        path.write_bytes(data)
        result.update(video=video, bytes=len(data), sha256=hashlib.sha256(data).hexdigest())
        result['mediaStore'] = device.shell('content', 'query', '--uri', 'content://media/external/video/media',
                                            '--projection', '_id:_display_name:relative_path:duration:width:height', check=False)
        if shutil.which('ffprobe'):
            process = subprocess.run(['ffprobe', '-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', str(path)], capture_output=True, check=True, timeout=30)
            probe = json.loads(process.stdout)
            result['probe'] = validate_video_probe(probe)
            (directory / 'native-video-ffprobe.json').write_text(json.dumps(probe, indent=2))
        else:
            raise RuntimeError('ffprobe is required for native video timing/frame validation')
        if shutil.which('ffmpeg'):
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(path), '-frames:v', '1', str(directory/'native-video-first-frame.png')], capture_output=True, check=True, timeout=30)
            result['firstFrameDecoded'] = True
            result['intervalPixelEvidence'] = inspect_native_frames(path,directory)
        if not result['albumSaved']:
            raise RuntimeError('Video persisted in the app, but native album completion was not confirmed')
        if any(item['status'] != 'captured' for item in records):
            raise RuntimeError('Video completion/library evidence failed')
        result['status'] = 'captured'
    except Exception as error:
        result.update(status='failed', error=str(error))
        # The persisted-media audit intentionally force-stops the app. Preserve
        # the original export failure rather than inventing a second capture failure.
        activity=device.shell('dumpsys','activity','activities',check=False)
        resumed='\n'.join(line for line in activity.splitlines()
                          if 'ResumedActivity' in line or 'topResumedActivity' in line)
        if PACKAGE in resumed:
            records.append(capture(device, directory, 'video-export-result', 'video-create', [], open_route=False))
        else:
            result['captureSkippedReason']='App not foreground after inspection; original failure retained'
    (directory / 'video-native-export.json').write_text(json.dumps(result, indent=2, ensure_ascii=False))
    detail = ': ' + result.get('error', '') if result['status'] == 'failed' else ''
    print(f"{directory.name}/video-native-export: {result['status']}{detail}", flush=True)
    if result['status'] == 'failed' and isinstance(result.get('videoPathEvidence'), dict):
        print_video_path_evidence(result['videoPathEvidence'])
    records.append(result)
    return records


def wait_for_visual_profile(device, size, density, timeout_seconds=25):
    """Wait for the actual Android screenshot surface after wm size/density changes."""
    expected = tuple(int(part) for part in size.split('x'))
    deadline = time.monotonic() + timeout_seconds
    observed = None
    while True:
        screenshot = device.run('exec-out', 'screencap', '-p', binary=True)
        if screenshot[:8] != b'\x89PNG\r\n\x1a\n' or len(screenshot) < 24:
            raise RuntimeError('Native screenshot surface did not return a valid PNG')
        observed = struct.unpack('>II', screenshot[16:24])
        if observed == expected:
            return {'requestedPixels': list(expected), 'observedPixels': list(observed), 'density': density}
        if time.monotonic() >= deadline:
            raise RuntimeError(f'Display viewport did not settle: requested={expected}, captured={observed}')
        time.sleep(.5)


def capture_design_matrix(device, output, records, manifest, profiles=None):
    """Capture actual Android UI for the selected disposable-emulator widths."""
    profiles = DESIGN_PROFILES if profiles is None else profiles
    screens = [
        ('camera', 'camera', ['프로젝트 선택', '사진 촬영'], None),
        ('records', 'studio', ['QA 데모', '내 프로젝트'], None),
        ('project', f'project/{PROJECT}', ['QA 데모', '프로젝트 설정 열기'], None),
        ('compare', f'project/{PROJECT}/compare', ['전후 사진 비교', '이전 · #1', '현재 · #3'], None),
        ('measurements', f'project/{PROJECT}/measurements', ['수치 기록', 'QA 데모'], None),
        ('video-home', 'trip-clip', ['변화 영상 만들기'], None),
        ('video-create', 'video-create', ['변화 영상 만들기', 'QA 데모'], None),
        ('video-library', 'video-library', ['영상 관리', '저장한 영상'], None),
        ('settings', 'settings', ['설정', '기준 사진 표시'], None),
        ('account', 'account', ['로그인하고 기록을 보호하세요.'], None),
        ('project-settings', f'project/{PROJECT}', ['프로젝트 설정', '변경 저장', '이름'],
         (['프로젝트 설정 열기'], '프로젝트 설정 열기')),
        ('video-photos', 'video-create', ['사진 선택', '전체 선택'],
         (['변화 영상 만들기'], '사진 수', 'summary')),
    ]
    manifest['visualDesignMatrix'] = {
        'profiles': [{'name': p, 'size': size, 'density': dpi,
                      'widthDp': round(int(size.split('x')[0]) * 160 / dpi)}
                     for p, size, dpi in profiles],
        'variants': [{'name': name, 'theme': theme, 'appFont': font, 'systemFontScale': scale}
                     for name, theme, font, scale in DESIGN_VARIANTS],
        'screens': [name for name, _, _, _ in screens],
        'screenshotsAreActualAndroid': True,
        'designGuideMatchRequiresVisualReview': True,
        'notTested': ['TalkBack spoken order', 'real login and Play Billing',
                      'Health Connect', 'signed Play installation', 'private user media'],
    }
    for profile, size, density in profiles:
        device.shell('am', 'force-stop', PACKAGE)
        device.shell('wm', 'size', size)
        device.shell('wm', 'density', density)
        settled = wait_for_visual_profile(device, size, density)
        manifest['visualDesignMatrix'].setdefault('displaySettleEvidence', {})[profile] = settled
        for variant, theme, app_font, system_scale in DESIGN_VARIANTS:
            directory = output / profile / variant
            directory.mkdir(parents=True, exist_ok=True)
            device.shell('settings', 'put', 'system', 'font_scale', system_scale)
            device.seed(True, app_font, theme_mode=theme)
            for name, route, expected, action in screens:
                record = capture(device, directory, name, route, expected, action)
                record.update(profile=profile, variant=variant,
                              theme=theme, fontScale=system_scale, appFont=app_font)
                (directory / f'{name}.json').write_text(json.dumps(record, indent=2, ensure_ascii=False))
                records.append(record)
            if variant == 'dark-150':
                record = capture(device, directory, 'onboarding-large-font', 'settings',
                                 ['첫 사진을 남겨 보세요', '다음'],
                                 onboarding_welcome)
                record.update(profile=profile, variant=variant, theme=theme,
                              fontScale=system_scale, appFont=app_font)
                records.append(record)
            if variant == 'dark-100':
                device.seed(False, app_font, theme_mode=theme)
                record = capture(device, directory, 'empty-projects', 'studio',
                                 ['내 프로젝트'], None)
                record.update(profile=profile, variant=variant, theme=theme, fontScale=system_scale)
                records.append(record)
        (output / profile / 'device.txt').write_text(
            device.shell('wm', 'size') + device.shell('wm', 'density') +
            device.shell('getprop', 'ro.build.version.sdk'))
    device.shell('settings', 'put', 'system', 'font_scale', '1.0')


def finish_emulator_capture(device, output):
    errors = {}
    try:
        logcat = device.run('logcat', '-d', timeout=8)
        (output / 'logcat.txt').write_text(logcat, encoding='utf-8')
    except (RuntimeError, subprocess.TimeoutExpired, OSError) as error:
        errors['logcat'] = str(error)
        if isinstance(error, AdbTransportError):
            return errors

    for command in [('am', 'force-stop', PACKAGE), ('wm', 'size', 'reset'),
                    ('wm', 'density', 'reset'), ('settings', 'put', 'system', 'font_scale', '1.0')]:
        try:
            device.shell(*command, timeout=5)
        except (RuntimeError, subprocess.TimeoutExpired, OSError) as error:
            errors[shlex.join(command)] = str(error)
            if isinstance(error, AdbTransportError):
                break
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apk', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--serial')
    parser.add_argument('--trust-manifest',type=Path)
    parser.add_argument('--scenario', choices=('all','keyboard','visual','project-capture'), default='all')
    parser.add_argument('--profile', choices=tuple(p[0] for p in (*PROFILES, *DESIGN_PROFILES)),
                        help='Capture one profile for all or visual; omit for the full scenario')
    args = parser.parse_args()
    if args.profile is not None and args.scenario not in ('all', 'visual'):
        parser.error('--profile is supported only for the all and visual scenarios')
    scenario_profiles = DESIGN_PROFILES if args.scenario == 'visual' else PROFILES
    selected_profiles = ([item for item in scenario_profiles if item[0] == args.profile]
                         if args.profile is not None else scenario_profiles)
    if not selected_profiles:
        parser.error(f'profile {args.profile!r} is not valid for scenario {args.scenario!r}')
    args.output.mkdir(parents=True, exist_ok=True)
    if args.scenario == 'all':
        fixtures=args.output/'synthetic-fixtures';fixtures.mkdir(exist_ok=True)
        for index in (1,2,3):
            for preview in (False,True):
                (fixtures/f'card-{index}{"-preview" if preview else ""}.jpg').write_bytes(fixture_jpeg(index,preview))
    device = Device(args.serial)
    records = []
    manifest = dict(package=PACKAGE, scenario=args.scenario, apkSha256=hashlib.sha256(args.apk.read_bytes()).hexdigest(),
                    fixture=('empty synthetic guest library; no user images' if args.scenario == 'keyboard' else
                             'two synthetic projects and numbered cards; no user images' if args.scenario == 'project-capture' else
                             'host-generated synthetic monochrome numbered cards1/2/3; no user images'),
                    network='Network state not independently verified by this capture; refer to separate preflight evidence if available; continuous isolation not verified',
                    limits=['No signed-in/cloud/billing operations', 'No actual Health Connect import',
                            'Photo editor requires login: guest capture shows the real login-required alert'], captures=records)
    if args.profile is not None:
        manifest['selectedProfile'] = args.profile
    if args.scenario == 'project-capture':
        manifest['projectCaptureVerification'] = dict(
            outcome='not_started', appStorageVerified=False, queueCompletionVerified=False,
            deviceAlbumVerified=False, physicalDeviceVerified=False,
            integrityScope='Two recorded observation times only; later changes are unverified')
        manifest['limits'].extend(['Save queue completion is not verified',
                                   'Device album and physical camera are not tested',
                                   'Integrity after the recorded observations is not verified'])
    if args.trust_manifest:
        manifest['apkTrust']=json.loads(args.trust_manifest.read_text())
    verified_emulator = False
    try:
        if args.scenario == 'project-capture':
            manifest['projectCaptureVerification']['outcome'] = 'in_progress'
            validate_project_capture_trust(manifest.get('apkTrust', {}), manifest['apkSha256'])
            verify_project_capture_emulator(device, require_clean_install=True)
        elif device.shell('getprop', 'ro.kernel.qemu', timeout=10).strip() != '1':
            raise RuntimeError('Refusing to seed a physical Android device')
        verified_emulator = True
        if args.scenario == 'project-capture':
            disable_wifi_for_android_qa(device)
            device.shell('svc', 'data', 'disable')
            manifest['networkEvidence'] = wait_for_project_capture_network_off(device)
            if not manifest['networkEvidence']['verified']:
                raise RuntimeError('Project capture network isolation could not be verified')
            manifest['network'] = ('Wi-Fi service disabled, GSM data unregistered and no active default or current '
                                   'networks verified twice before app launch; continuous isolation not verified')
            manifest['limits'].append('QA APK uses -g; permission-denial behavior is not verified')
        device.run('install', '-r', '-g', args.apk.resolve())
        manifest['hierarchyBackend']=prepare_native_hierarchy(device,args.output)
        if args.scenario != 'project-capture':
            disable_wifi_for_android_qa(device)
            device.shell('svc', 'data', 'disable')
            manifest['network'] = ('Wi-Fi and mobile data disable requested; refer to separate preflight evidence '
                                   'if available; continuous isolation not verified')
        device.shell('input', 'keyevent', 'KEYCODE_WAKEUP')
        device.shell('wm', 'dismiss-keyguard')
        manifest['systemLauncherHealth'] = recover_launcher_anr(device, args.output / 'system-diagnostics')
        if args.scenario == 'project-capture':
            profile, size, density = PROFILES[0]
            device.shell('wm', 'size', size)
            device.shell('wm', 'density', density)
            wait_for_visual_profile(device, size, density)
            directory = args.output / profile
            directory.mkdir(exist_ok=True)
            app_dir = device.seed(True, multi_project=True)
            record = capture(
                device, directory, 'project-card-capture', 'studio', ['사진 촬영'],
                lambda current: project_card_capture(current, app_dir, directory))
            storage_verified = False
            if record.get('status') == 'captured':
                try:
                    validate_project_capture_evidence(record.get('actionEvidence'), directory, app_dir)
                    storage_verified = True
                except (RuntimeError, ValueError, TypeError, KeyError, AttributeError, OSError) as error:
                    record.update(status='failed', error='Project capture evidence rejected: ' + str(error))
                    (directory / 'project-card-capture.json').write_text(json.dumps(record, indent=2, ensure_ascii=False))
            manifest['projectCaptureVerification'].update(
                appStorageVerified=storage_verified, outcome='partial' if storage_verified else 'failed')
            records.append(record)
            if storage_verified:
                print('::warning::Project capture verifies app-private storage at two observations only; save queue, device album and physical camera remain unverified.', flush=True)
            (directory / 'device.txt').write_text(device.shell('wm', 'size') +
                device.shell('wm', 'density') + device.shell('getprop', 'ro.build.version.sdk'))
        elif args.scenario == 'visual':
            capture_design_matrix(device, args.output, records, manifest, selected_profiles)
        else:
            for profile, size, density in selected_profiles:
                device.shell('am', 'force-stop', PACKAGE)
                device.shell('wm', 'size', size)
                device.shell('wm', 'density', density)
                wait_for_visual_profile(device, size, density)
                time.sleep(3)
                directory = args.output / profile
                directory.mkdir(exist_ok=True)
                if args.scenario == 'all':
                    device.seed(False)
                    record = capture(device, directory, 'create-project', 'studio', ['프로젝트 이름', '목표 기록 수'],
                                     (['내 프로젝트'], '새 프로젝트 만들기'))
                    record['profile'] = profile
                    records.append(record)
                device.seed(False, 'large')
                device.shell('settings', 'put', 'system', 'font_scale', '1.3')
                records.append(capture(device, directory, 'create-project-large-font-keyboard', 'studio',
                                       ['프로젝트 이름'], creation_keyboard))
                records.append(capture(device,directory,'create-project-large-font-submitted','studio',
                                       ['QA_keyboard_large_font'],creation_submit,open_route=False))
                device.shell('settings', 'put', 'system', 'font_scale', '1.0')
                if args.scenario == 'keyboard':
                    (directory / 'device.txt').write_text(device.shell('wm', 'size') + device.shell('wm', 'density') + device.shell('getprop', 'ro.build.version.sdk'))
                    continue
                device.seed(True)
                screens = [
                    ('camera', 'camera', ['프로젝트 선택', '사진 촬영'], None),
                    ('records', 'studio', ['QA 데모', '내 프로젝트'], None),
                    ('project', f'project/{PROJECT}', ['QA 데모', '프로젝트 설정 열기'], None),
                    ('project-metrics', f'project/{PROJECT}', ['QA 데모', '수치 기록', '전체 수치 기록 보기'], (['QA 데모'], '수치')),
                    ('project-stats', f'project/{PROJECT}', ['QA 데모', '기록 달성률', '촬영 알림'], (['QA 데모'], '통계')),
                    ('project-settings', f'project/{PROJECT}', ['프로젝트 설정', '변경 저장', '이름'], (['프로젝트 설정 열기'], '프로젝트 설정 열기')),
                    ('project-reminder', f'project/{PROJECT}', ['촬영 알림 설정 닫기', '촬영 알림', '요일'], open_project_reminder),
                    ('photo', f'photo/{PHOTO}', ['기록 상세'], None),
                    ('photo-measurement', f'photo/{PHOTO}?measurement=1', ['몸무게', '체지방률', '저장'], None),
                    ('edit-login-required', 'edit?' + urlencode({'photoId': PHOTO}), ['로그인이 필요합니다', '사진 편집은 무료 로그인부터'], None),
                    ('compare', f'project/{PROJECT}/compare', ['전후 사진 비교', '이전 · #1', '현재 · #3'], None),
                    ('measurements', f'project/{PROJECT}/measurements', ['수치 기록', 'QA 데모'], None),
                    ('measurement-create', f'project/{PROJECT}/measurements?add=1', ['몸무게', '저장'], None),
                    ('video', 'trip-clip', ['변화 영상 만들기'], None),
                    ('video-create', 'video-create', ['변화 영상 만들기', 'QA 데모'], None),
                    ('video-photos', 'video-create', ['사진 선택', '전체 선택'], (['변화 영상 만들기'], '사진 수','summary')),
                    ('video-interval', 'video-create', ['사진 간격', '적용'], (['변화 영상 만들기'], '사진 간격','summary')),
                    ('video-quality', 'video-create', ['영상 화질', '적용'], (['변화 영상 만들기'], '화질','summary')),
                    ('video-ratio', 'video-create', ['화면 비율', '적용'], (['변화 영상 만들기'], '화면 비율','summary')),
                    ('video-overlay', 'video-create', ['텍스트 오버레이', '적용'], (['변화 영상 만들기'], '텍스트','summary')),
                    ('video-library', 'video-library', ['영상 관리', '저장한 영상'], None),
                    ('settings', 'settings', ['설정', '기준 사진 표시'], None),
                    ('settings-reference', 'settings', ['기준 사진 표시', '닫기'], (['기준 사진 표시'], '기준 사진 표시','summary')),
                    ('legacy-studio', 'legacy-studio', ['사진과 영상을 관리하세요.'], None),
                    ('legacy-advanced-settings', 'advanced-settings', ['기본값 설정'], None),
                    ('account', 'account', ['로그인하고 기록을 보호하세요.'], None),
                    ('capture-preview', 'capture-preview?' + urlencode({'id': PHOTO}), ['촬영 미리보기', '다시 촬영'], None),
                ]
                for name, route, expected, action in screens:
                    record = capture(device, directory, name, route, expected, action)
                    record['profile'] = profile
                    records.append(record)
                device.seed(True, 'large')
                device.shell('settings', 'put', 'system', 'font_scale', '1.3')
                records.append(capture(device, directory, 'onboarding-welcome-large-font', 'settings',
                                       ['첫 사진을 남겨 보세요', '다음'], onboarding_welcome))
                records.append(capture(device, directory, 'onboarding-scroll-large-font', 'settings',
                                       ['다음', '닫기'], onboarding_scrolled))
                device.shell('settings', 'put', 'system', 'font_scale', '1.0')
                device.seed(True)
                records.extend(video_failure_and_background_smoke(device,directory))
                records.extend(video_smoke(device, directory,restart=False))
                (directory / 'device.txt').write_text(device.shell('wm', 'size') + device.shell('wm', 'density') + device.shell('getprop', 'ro.build.version.sdk'))
    except AdbTransportError as error:
        if args.scenario == 'project-capture':
            manifest['projectCaptureVerification'].update(outcome='failed', appStorageVerified=False)
        manifest['fatalError'] = str(error)
        manifest['fatalKind'] = 'adb-transport'
        raise
    except Exception as error:
        if args.scenario == 'project-capture':
            manifest['projectCaptureVerification'].update(outcome='failed', appStorageVerified=False)
        manifest['fatalError'] = str(error)
        raise
    finally:
        manifest['captured'] = sum(item.get('status') == 'captured' for item in records)
        manifest['failed'] = sum(item.get('status') != 'captured' for item in records)
        if verified_emulator and manifest.get('fatalKind') != 'adb-transport':
            errors = finish_emulator_capture(device, args.output)
            if errors:
                manifest['diagnosticErrors'] = errors
        (args.output / 'capture-manifest.json').write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding='utf-8')
    if manifest['failed']:
        raise SystemExit(f"{manifest['failed']} requested native captures failed; inspect capture-manifest.json and failure screenshots")


if __name__ == '__main__':
    main()
