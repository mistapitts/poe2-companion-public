'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/isolated-env');
const { WindowsInputBridge } = require('../overlay/win-input');

// Exercise the bridge's decision boundary with synthetic identities and commands.
// Nothing launches a helper or interacts with Windows.
test('follow-on native input requires a verified foreground identity', async () => {
  const bridge = new WindowsInputBridge();
  const commands = [];
  let identity = '';
  bridge._send = async (command, payload) => {
    commands.push({ command, payload });
    if (command === 'POE_FOREGROUND_ID') return { ok: true, value: identity };
    if (command === 'COPY_ITEM') return { ok: true, value: 'EMPTY' };
    return { ok: true, value: 'dispatched' };
  };
  assert.equal((await bridge.sendPauseKey('esc')).ok, false);
  assert.equal((await bridge.copyHoveredItem()).status, 'not-focused');
  assert.ok(commands.every(({ command }) => command === 'POE_FOREGROUND_ID'));

  identity = '1200:4500';
  const verified = await bridge.getForegroundPoe2Identity();
  assert.equal(verified, identity);
  await bridge.sendPauseKey('esc', verified);
  await bridge.copyHoveredItem('price', verified);
  assert.deepEqual(commands.slice(-2), [
    { command: 'PAUSE', payload: '1200:4500|esc' },
    { command: 'COPY_ITEM', payload: '1200:4500' },
  ]);
});
