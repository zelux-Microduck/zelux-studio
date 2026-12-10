import assert from 'node:assert/strict';
import { hostPowerClick, dismissHostPower } from '../js/host-power.js';
import { Link } from '../js/link.js';

// Record the exact wire frames. No socket connects to a host.
globalThis.WebSocket = class {
  static OPEN = 1;
  readyState = 1;
  frames = [];
  send(text) { this.frames.push(JSON.parse(text)); }
};

function setup(action = 'reboot') {
  const link = new Link();
  const socket = new WebSocket();
  link.ws = socket;
  link.route = '/settings';
  link.setStatus('open');
  link._handle({ t: 'hello', caps: { sim: false } });
  const messages = [];
  const dialogs = [];
  const page = { isConnected: true };
  const ctx = {
    link,
    cmd: (...args) => link.cmd(...args),
    confirm: opts => new Promise(resolve => {
      dialogs.push(resolve);
      opts.signal.addEventListener('abort', () => resolve(false), { once: true });
    }),
    toast: (message, kind) => messages.push({ message, kind }),
    toastError: err => messages.push({ message: err.message, kind: 'error' }),
  };
  const click = hostPowerClick(ctx, action);
  const event = { currentTarget: { closest: () => page } };
  return { link, socket, ctx, page, messages, dialogs, click: () => click(event) };
}

async function confirmed(action) {
  const x = setup(action);
  const done = x.click();
  await x.click();
  assert.equal(x.dialogs.length, 1);
  assert.equal(x.socket.frames.length, 0);
  x.dialogs[0](true);
  await Promise.resolve();
  await x.click();
  assert.equal(x.dialogs.length, 1);
  assert.equal(x.socket.frames.length, 1);
  const frame = x.socket.frames[0];
  assert.deepEqual(frame, { t: 'cmd', id: frame.id, name: 'sys.' + action, args: { confirm: true }, timeout: 15 });
  return { ...x, done, reply: result => x.link._handle({ t: 'result', id: frame.id, ...result }) };
}

for (const action of ['poweroff', 'reboot']) {
  const x = await confirmed(action);
  x.reply({ ok: true, data: { ok: true, accepted: true, action } });
  await x.done;
  assert.equal(x.messages[0].kind, 'ok');
  assert.match(x.messages[0].message, /系统已接受/);
}
for (const data of [{ ok: true, note: 'legacy response' }, { ok: true }, {},
  { accepted: true, action: 'poweroff' }, { ok: true, accepted: 'true', action: 'poweroff' },
  { ok: true, accepted: true, action: 'reboot' }]) {
  const x = await confirmed('poweroff');
  x.reply({ ok: true, data });
  await x.done;
  assert.equal(x.messages[0].kind, 'warn');
}
for (const change of [
  x => { x.link.setStatus('closed'); }, x => { x.link.hello = null; },
  x => { x.link.hello.caps.sim = true; },
]) {
  const x = setup();
  change(x);
  await x.click();
  assert.equal(x.messages[0].kind, 'warn');
  assert.equal(x.dialogs.length, 0);
  assert.equal(x.socket.frames.length, 0);
}
for (const cancel of [
  x => x.dialogs[0](false),
  () => dismissHostPower(),
  x => { x.link.setStatus('reconnecting'); x.link.setStatus('open'); },
  x => { x.link.ws = new WebSocket(); x.dialogs[0](true); },
  x => { x.page.isConnected = false; x.dialogs[0](true); },
  x => { x.link.route = '/drivers'; x.dialogs[0](true); },
]) {
  const x = setup();
  const done = x.click();
  cancel(x);
  await done;
  assert.equal(x.socket.frames.length, 0);
  assert.equal(x.link.ws.frames.length, 0);
}
{
  const x = await confirmed('reboot');
  x.link.disconnect();
  await x.done;
  assert.equal(x.messages[0].kind, 'warn');
  assert.match(x.messages[0].message, /未收到重启回执/);
  assert.equal(x.socket.frames.length, 1);
}
{
  const x = await confirmed('poweroff');
  x.reply({ ok: false, code: 'denied', error: '系统拒绝关机' });
  await x.done;
  assert.deepEqual(x.messages, [{ kind: 'error', message: '系统拒绝关机' }]);
}
{
  const x = setup();
  x.link.ws = null;
  globalThis.location = { protocol: 'http:', host: 'device.invalid' };
  x.link.connect();
  assert.equal(x.link.hello, null, 'new socket must not reuse a previous physical-mode hello');
  const oldSocket = x.link.ws;
  oldSocket.readyState = 3;
  x.link.connect();
  x.link.setStatus('open');
  oldSocket.onmessage({ data: JSON.stringify({ t: 'hello', caps: { sim: false } }) });
  oldSocket.onclose({ code: 4401 });
  assert.equal(x.link.hello, null, 'late hello from a previous socket cannot authorize host power');
  assert.equal(x.link.status, 'open');
}
console.log('PASS: host power wire, explicit acceptance, legacy response, simulation, cancel, duplicate and stale requests');
