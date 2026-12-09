import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { JOINTS } from '../js/duck2d.js';
import { hasFreshJointPositions } from '../js/servo-maintenance.js';
import { get } from '../js/ui.js';

// Exercise the actual overview card and its click handler without a canvas or a robot.
const labels = [];
function h(tag, attrs, ...children) {
  labels.push(...[attrs, ...children].filter(child => typeof child === 'string'));
  return { dataset: {}, addEventListener() {}, append() {}, click: attrs?.onclick || attrs?.onClick };
}
const env = vm.createContext({
  h, get, hasFreshJointPositions, DASH: '—', icon() {}, btn: label => h('button', label),
  card: options => h('section', options.title), createDuck: () => ({ setPose() {} }),
});
const source = readFileSync(new URL('../js/pages/overview.js', import.meta.url), 'utf8');
vm.runInContext(source.replace(/import\s*\{[\s\S]*?\}\s*from\s*'[^']+';/g, '').replace(/export /g, ''), env);

let frameFresh = true;
const routes = [];
const ctx = {
  link: { online: true, hello: { caps: { sim: false } } },
  store: { get: key => key === 'frameFresh' && frameFresh },
  go: path => routes.push(path),
};
env.page(ctx);
const card = vm.runInContext('el.devices[0]', env);
card.button.click();
assert.deepEqual(routes, ['/servos']);
assert.ok(!labels.includes('写入主控'), 'the overview must not offer a hardware write');

const joints = JOINTS.map(() => 0);
const robot = { telemetry: { source: 'robotd.robot.state', fresh: true }, state: { joints } };
const physical = { available: true, simulated: false, runtime: { simulated: false }, sensor: { ready: false } };
// The reported board has 15 draft entries, no archived calibration and no Studio bus lease.
const state = { ts: 100, servo_session: null, robot, imu: { management: physical }, servos: { bus: 'shared', online: 0, items: [],
  draft: { dirty: 15, changed: JOINTS.map(joint => joint.id) },
  calibration: { saved_servos: 0, total_servos: 15, complete: false } } };
function expectCard(text, status) {
  env.paintDevices(ctx, state);
  assert.equal(card.detail.textContent, text);
  assert.equal(card.button.dataset.state, status);
}
expectCard(`${joints.length} 颗在线`, 'done');
state.servos.items = JOINTS.map(({ id }) => ({ id, pos: 2048 }));
for (const invalid of [null, { ...robot, telemetry: { ...robot.telemetry, fresh: false } },
  { ...robot, telemetry: { fresh: true, source: 'unknown' } }, { ...robot, state: { joints: joints.slice(1) } },
  { ...robot, state: { joints: [NaN, ...joints.slice(1)] } }]) {
  state.robot = invalid;
  expectCard('在线数量暂不可用', 'todo');
}
state.robot = robot;
ctx.link.hello.caps.sim = true;
expectCard('模拟模式', 'todo');
delete ctx.link.hello.caps.sim;
expectCard('在线数量暂不可用', 'todo');
ctx.link.hello.caps.sim = false;
for (const management of [null, { available: false, simulated: false }, { ...physical, available: false },
  { ...physical, runtime: null }, { ...physical, runtime: {} }, { ...physical, simulated: null }]) {
  state.imu.management = management;
  expectCard('在线数量暂不可用', 'todo');
}
for (const management of [{ ...physical, simulated: true }, { ...physical, runtime: { simulated: true } }]) {
  state.imu.management = management;
  expectCard('模拟模式', 'todo');
}
state.imu.management = physical;
state.servo_session = { since: 98, online: 15 };
expectCard(`${joints.length} 颗在线`, 'done');
const sample = { bus: 'taken', source: 'robotd', ts: 98, online: 2, ids: [20, 21], items: [{ id: 20 }, { id: 21 }] };
state.servos = { ...sample };
expectCard('2 颗在线 · 调试中', 'todo');
state.servos.ts = 100.0004; // Agent rounds the outer frame timestamp.
expectCard('2 颗在线 · 调试中', 'todo');
state.servos.ts = 97.9996;
expectCard('2 颗在线 · 调试中', 'todo');
state.servos = { ...sample, online: 0, ids: [], items: [] };
expectCard('0 颗在线 · 调试中', 'todo');
state.servos = { ...sample, ts: 97.99 };
expectCard(`${joints.length} 颗在线 · 调试中`, 'todo');
state.robot = null;
for (const sampleOverride of [{ ts: 97.99 }, { ts: 100.002 }, { ts: undefined }, { source: 'unknown' },
  { online: 1 }, { ids: [20, 20] }, { ids: [-1, 21] }, { items: [{ id: 20 }, { id: 22 }] },
  { items: [{ id: 20 }, { id: 20 }] }, { items: [], ids: undefined, online: 2 }]) {
  state.servos = { ...sample, ...sampleOverride };
  expectCard('在线数量暂不可用 · 调试中', 'todo');
}
state.servos = { ...sample };
state.imu.management = { ...physical, available: false };
expectCard('在线数量暂不可用 · 调试中', 'todo');
state.imu.management = { ...physical, runtime: { simulated: true } };
expectCard('模拟模式', 'todo');
state.imu.management = physical;
state.servo_session = null;
expectCard('在线数量暂不可用', 'todo');
frameFresh = false;
state.robot = robot;
expectCard('在线数量暂不可用', 'todo');
ctx.link.online = false;
expectCard('等待主控连接', 'todo');
console.log('PASS: overview physical batch count, fresh maintenance responders, fallback, runtime identity and lost connection');
