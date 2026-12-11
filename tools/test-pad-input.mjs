import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../js/pages/pad.js', import.meta.url), 'utf8');
const buttonsSource = readFileSync(new URL('../js/pad-buttons.js', import.meta.url), 'utf8');
const { bindPadButtons } = await import(`data:text/javascript;base64,${Buffer.from(buttonsSource).toString('base64')}`);
const calls = [];
const commands = [];
let response = { accepted: true, seq: 901 };
let focused = true;
const toasts = [];
const context = vm.createContext({
  bindPadButtons,
  document: { hidden: false, hasFocus: () => focused },
  toast: (...args) => toasts.push(args),
  setInterval: () => 1, clearInterval: () => {}, setTimeout,
});
vm.runInContext(source.replace(/import\s*\{[\s\S]*?\}\s*from\s*'[^']+';/g, '').replace(/export /g, ''), context);
context.pageContext = {
  link: { online: true },
  state: () => ({ sys: { backend: 'sim' }, pad: { seq: 900 } }),
  run: async (method, args) => {
    commands.push({method, args});
    return {drive_state: args.op === 'policy' && args.on ? 'ready' : 'owned', lease_generation: 42};
  },
  cmd: async (method, args) => { calls.push({ method, args }); return response; },
};
const run = code => vm.runInContext(code, context);
for (const [raw, expected] of [[0, 0], [.079, 0], [.08, 0], [-.08, 0],
  [.5, ((.5 - .08) / .92) ** 1.6], [-.5, -(((.5 - .08) / .92) ** 1.6)], [1, 1], [-1, -1], [2, 1], [-2, -1]]) {
  assert.ok(Math.abs(run(`shape(${raw})`) - expected) < 1e-12, 'UI must match Agent deadzone and expo');
}
assert.equal(run('shape(NaN)'), 0);
assert.equal(run('shape(Infinity)'), 0);
assert.match(run('motionText({}, {})'), /反馈缺失或过期/);
context.motionState = {telemetry: {fresh: true}, state: {move: {
  requested: [.4, 0, 0], applied: [.05, 0, 0], limited_by: ['trial'],
}}};
assert.match(run('motionText({drive_owner: "web"}, motionState)'), /实际采用：0.05/);
assert.match(run('motionText({}, motionState)'), /限制：trial/);
run('motionState.telemetry.fresh = false');
assert.doesNotMatch(run('motionText({}, motionState)'), /实际采用：0.05/);
run('ctxRef = pageContext; axes.ly = -0.5; activeSticks.add("l"); el.hintText = { textContent: "" }; sendSticks();');
await Promise.resolve();
assert.equal(calls[0].args.seq, 901, 'new page must advance the Agent replay watermark');
assert.equal(calls[0].args.ly, -0.5, 'dragged axes reach the wire');
response = { accepted: false, dropped: true, seq: 1200 };
run('sendSticks()');
await Promise.resolve();
assert.match(run('el.hintText.textContent'), /同步摇杆序号/);
response = { accepted: true, seq: 1201 };
run('sendSticks()');
await Promise.resolve();
assert.equal(calls.at(-1).args.seq, 1201, 'rejection resynchronizes even before state refresh');
response = { accepted: false, reason: '请先启用驾驶' };
run('sendSticks()');
await Promise.resolve();
assert.equal(run('el.hintText.textContent'), '请先启用驾驶');
run('leaseGeneration = 901; axes.ly = 0; stopStickInput()');
assert.equal(calls.at(-2).args.ly, 0, 'release sends zero axes');
assert.equal(calls.at(-1).method, 'pad.stop', 'release explicitly stops velocity');
run('axes.ly = -1; timer = 1; suspendDriving()');
assert.equal(run('axes.ly'), 0);
assert.equal(run('activeSticks.size'), 0);
assert.equal(calls.at(-1).args.on, false, 'focus loss revokes driving');
const count = calls.length;
focused = false;
run('sendSticks()');
assert.equal(calls.length, count, 'background page sends no stick heartbeat');
assert.ok(source.includes("window.removeEventListener('blur', suspendDriving)"));
assert.ok(source.includes("document.removeEventListener('visibilitychange', visibilityChanged)"));
assert.ok(!source.slice(source.indexOf('export function mount'), source.indexOf('export function unmount')).includes('axisBox.map = {}'));
focused = true;
run('timer = 0; leaseGeneration = null; drive(true)');
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(run('leaseGeneration'), 42, 'lease is saved only after Agent confirms enable');
assert.equal(run('timer'), 0, 'taking control must not enable a policy or send sticks');
assert.equal(commands.at(-1).args.op, 'control');
run('setPolicy(true)');
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(run('timer'), 1, 'stick heartbeat begins only after policy confirmation');
assert.equal(calls.at(-1).args.lease_generation, 42, 'stick stream carries the active generation');
assert.equal(commands.at(-1).args.op, 'policy');
run('setPolicy(false)');
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(run('timer'), 0, 'stopping policy stops stick delivery');
assert.equal(run('leaseGeneration'), 42, 'stopping policy retains page ownership');
assert.equal(commands.at(-1).args.on, false);
assert.equal(commands.at(-1).args.op, 'policy');
run('setPolicy(true)');
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(run('timer'), 1, 'policy may restart using the same page lease');
let finishEnable;
context.pageContext.run = () => new Promise(resolve => { finishEnable = resolve; });
run('stopStream(false); leaseGeneration = null; drive(true)');
run('suspendDriving()');
focused = true; // Refocusing must not resurrect an enable initiated before blur.
finishEnable({drive_state: 'owned', lease_generation: 43});
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(run('timer'), 0, 'late enable after blur must not start heartbeat');
assert.equal(run('leaseGeneration'), null);
assert.equal(calls.at(-1).args.on, false, 'late accepted lease is released');
assert.equal(calls.at(-1).args.op, 'control', 'page departure releases ownership, never shuts policy down');
// A previous mount's completion must not erase or stop the new mount's lease.
run('drivePending = false; drive(true)');
const oldCompletion = finishEnable;
run('lifecycleEpoch += 1; drivePending = true; leaseGeneration = 99; timer = 1');
oldCompletion({drive_state: 'owned', lease_generation: 44});
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(run('leaseGeneration'), 99);
assert.equal(run('timer'), 1);
assert.equal(run('drivePending'), true, 'old finally cannot clear new pending request');
assert.equal(calls.at(-1).args.lease_generation, 44, 'only the stale lease is released');
context.pageContext.run = async () => { throw new Error('exit confirmation failed'); };
run('drivePending = false; leaseGeneration = 99; timer = 1; axes.ly = -1; activeSticks.add("l"); drive(false)');
assert.equal(run('timer'), 0, 'exit stops heartbeat before awaiting confirmation');
assert.equal(run('axes.ly'), 0, 'exit clears stale movement');
assert.equal(run('activeSticks.size'), 0);
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(run('leaseGeneration'), 99, 'failed exit retains token for a safe retry');
context.pageContext.run = async (method, args) => {
  assert.equal(args.lease_generation, 99);
  assert.equal(args.op, 'control', 'exit is not a policy-disable operation');
  return {drive_state: 'off'};
};
run('drive(false)');
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(run('leaseGeneration'), null, 'confirmed exit clears token');
context.pageContext.run = () => new Promise(resolve => { finishEnable = resolve; });
run('leaseGeneration = 100; setPolicy(true)');
run('suspendDriving()');
finishEnable({drive_state: 'ready', lease_generation: 100});
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(run('timer'), 0, 'late policy response after blur cannot restart sticks');
assert.equal(run('leaseGeneration'), null);
assert.equal(calls.at(-1).args.op, 'control', 'late policy response releases page control only');

const listeners = new Map();
const keys = Object.fromEntries(['lt', 'rt', 'a'].map(key => [key, {
  dataset: { key }, classList: { add() {}, remove() {} }, setAttribute() {},
  hasAttribute() { return false; }, closest() { return this; },
}]));
context.gamepad = {
  querySelectorAll: () => Object.values(keys),
  addEventListener: (type, listener) => listeners.set(type, listener),
  removeEventListener: type => listeners.delete(type),
};
context.pageContext.run = async (method, args) => commands.push({ method, args });
context.pageContext.state = () => ({ pad: { armed: true } });
response = { accepted: true };
const fire = (type, key, id) => listeners.get(type)({ target: keys[key], pointerId: id, button: 0, preventDefault() {} });
const triggers = () => [calls.at(-1).args.lt, calls.at(-1).args.rt];
run('keyControls = bindGamepadKeys(gamepad, pageContext);');
const idleCount = calls.length;
fire('pointerdown', 'rt', 1);
assert.equal(calls.length, idleCount, 'unarmed trigger press must not be queued');
run('leaseGeneration = 70; startStream()');
assert.deepEqual(triggers(), [0, 0]);
const keyCount = commands.length;
fire('pointerdown', 'lt', 2);
assert.deepEqual(triggers(), [1, 0], 'left trigger sends its edge immediately');
fire('pointerdown', 'rt', 3);
assert.deepEqual(triggers(), [1, 1]);
fire('pointercancel', 'lt', 2);
assert.deepEqual(triggers(), [0, 1], 'the other trigger stays held after cancellation');
run('axes.ly = -0.5; sendSticks()');
assert.deepEqual(triggers(), [0, 1], 'sticks and trigger share the heartbeat');
assert.equal(calls.at(-1).args.ly, -0.5);
fire('lostpointercapture', 'rt', 3);
assert.deepEqual(triggers(), [0, 0], 'last release closes the beak');
assert.equal(calls.at(-1).args.ly, -0.5, 'closing the beak preserves walking input');
assert.equal(commands.length, keyCount, 'triggers never dispatch bound actions');
fire('pointerdown', 'a', 4);
assert.equal(commands.at(-1).args.key, 'a', 'pick keeps the existing action binding');
fire('pointerup', 'a', 4);
fire('pointerdown', 'rt', 5);
run('suspendDriving()');
assert.equal(calls.at(-1).args.op, 'control', 'losing focus releases ownership');
run('leaseGeneration = 71; startStream()');
assert.deepEqual(triggers(), [0, 0], 'a fresh lease cannot inherit an old trigger press');
let connectionChanged;
context.pageContext.store = { subscribe: () => () => {} };
context.pageContext.link.onStatus = cb => {
  connectionChanged = cb;
  return () => { connectionChanged = null; };
};
context.window = { addEventListener() {}, removeEventListener() {} };
Object.assign(context.document, { addEventListener() {}, removeEventListener() {} });
run('paint = () => {}; buildBindings = () => {}; mount(pageContext)');
fire('pointerdown', 'lt', 6);
assert.deepEqual(triggers(), [1, 0]);
context.pageContext.link.online = false;
connectionChanged();
assert.equal(run('keyControls.isHeld("lt")'), false, 'disconnect drops the local press');
assert.equal(run('leaseGeneration'), null);
context.pageContext.link.online = true;
connectionChanged();
assert.equal(run('timer'), 0, 'reconnecting alone cannot restart input');
run('unmount()');
assert.equal(connectionChanged, null, 'unmount detaches the connection listener');
console.log('pad input: replay recovery, axes, manual triggers, action binding, release and focus safety passed');
