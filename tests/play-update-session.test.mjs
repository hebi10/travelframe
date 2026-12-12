import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../lib/play-updates/session.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const exports = {};
runInNewContext(compiled, { exports });
const { createPlayUpdateSession: session, isCameraUpdateReady } = exports;

test('the update stays behind permission, capture, countdown and saving', () => {
  const gate = isCameraUpdateReady;
  const camera = { path: '/camera', permission: true, focused: true, ready: true, authLoading: false,
    modalOpen: false, capturing: false, saving: false, countdown: null, adjusting: false, guideBlocking: false };
  assert.equal(gate(camera), true);
  for (const key of ['permission', 'focused', 'ready']) {
    assert.equal(gate({ ...camera, [key]: false }), false, key);
  }
  for (const key of ['authLoading', 'modalOpen', 'capturing', 'saving', 'adjusting', 'guideBlocking']) {
    assert.equal(gate({ ...camera, [key]: true }), false, key);
  }
  assert.equal(gate({ ...camera, countdown: 3 }), false);
  assert.equal(gate({ ...camera, path: '/capture-preview' }), false);
  assert.equal(gate({ ...camera, path: '/video-create' }), false);
});

function confirm(current, safe = true) {
  const attempt = current.beginConfirmation(true);
  return attempt ? current.finishConfirmation(attempt, safe) : null;
}

test('an offered update waits for the safe home and is shown once per launch', () => {
  const current = session();
  assert.equal(current.update('available', false), null);
  assert.equal(current.update('available', true), 'available');
  current.dismiss();
  assert.equal(current.update('available', false), null);
  assert.equal(current.update('available', true), null);
  assert.equal(session().update('available', true), 'available');
});

test('leaving home dismisses an offer for the rest of the launch', () => {
  const current = session();
  assert.equal(current.update('store', true), 'store');
  assert.equal(current.update('store', false), null);
  assert.equal(current.update('store', true), null);
});

test('Play-owned downloads and downloaded updates take precedence', () => {
  const current = session();
  assert.equal(current.update('downloading', true), null);
  assert.equal(current.update('ready', false), null);
  assert.equal(current.update('ready', true), 'ready');
  current.dismiss();
  assert.equal(current.update('ready', false), null);
  assert.equal(current.update('ready', true), null);
  assert.equal(session().update('ready', true), 'ready');
});

test('an update click is ignored if a blocking action took over', () => {
  const current = session();
  assert.equal(current.update('available', true), 'available');
  assert.equal(confirm(current, false), null);
  assert.equal(confirm(current), null);
});

test('a cancelled native preparation cannot open Google Play', () => {
  const current = session();
  assert.equal(current.update('available', true), 'available');
  const attempt = current.beginConfirmation(true);
  assert.ok(attempt);
  current.dismiss();
  assert.equal(current.finishConfirmation(attempt, true), null);
});

test('leaving home during preparation invalidates installation even after returning home', () => {
  const current = session();
  assert.equal(current.update('ready', true), 'ready');
  const attempt = current.beginConfirmation(true);
  assert.ok(attempt);
  current.update('ready', false);
  assert.equal(current.update('ready', true), 'ready');
  assert.equal(current.finishConfirmation(attempt, true), null);
});

test('a cancelled Play confirmation does not repeat the launch prompt', () => {
  const current = session();
  assert.equal(current.update('available', true), 'available');
  assert.equal(confirm(current), 'update');
  assert.equal(current.update('available', true), null);
});

test('the store variant confirms by opening the Play listing', () => {
  const current = session();
  assert.equal(current.update('store', true), 'store');
  assert.equal(confirm(current), 'store');
});

test('a user-initiated failure can be retried once the home is safe', () => {
  const current = session();
  assert.equal(current.update('available', true), 'available');
  assert.equal(confirm(current), 'update');
  current.fail('update');
  assert.equal(current.update('none', false), null);
  assert.equal(current.update('none', true), 'retryUpdate');
  assert.equal(confirm(current), 'update');
  assert.equal(current.update('none', true), null);
});

test('an install retry requires another confirmation', () => {
  const current = session();
  assert.equal(current.update('ready', true), 'ready');
  assert.equal(confirm(current), 'install');
  current.fail('install');
  assert.equal(current.update('ready', true), 'retryInstall');
  assert.equal(confirm(current), 'install');
});

test('latest version, unavailable Play and offline state can leave the app alone', () => {
  assert.equal(session().update('none', true), null);
});
