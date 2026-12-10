import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { confirmedCenter, jointGroups, maintenanceView, servoPreviewState } from '../js/servo-maintenance.js';
import { JOINTS } from '../js/duck2d.js';

// Run the production entry point with mocked browser confirmation and transport.
// This is not a full DOM or physical-device acceptance test.
const source = readFileSync(new URL('../js/pages/servos.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const entry = source.match(/async function take\(ctx\) \{[\s\S]*?\n\}(?=\n\nasync function release)/)?.[0];
assert.ok(entry, 'production take entry point must exist');
let confirmed = false;
const calls = [];
const context = vm.createContext({ window: { confirm: message => {
  assert.match(message, /固定支撑/);
  return confirmed;
} }, toast() {} });
vm.runInContext(entry, context);
const ctx = { run: async (...args) => { calls.push(args); return { online: 15 }; } };
await context.take(ctx);
assert.equal(calls.length, 0, 'cancel must not acquire a session');
confirmed = true;
await context.take(ctx);
assert.equal(calls.length, 1);
assert.equal(calls[0][0], 'servo.bus');
assert.equal(calls[0][1].op, 'take');
assert.equal(calls[0][1].supported, true, 'explicit support confirmation reaches transport');
console.log('PASS: servo maintenance entry confirmation and cancellation');

const centerEntry = source.slice(source.indexOf('async function centerServos('), source.indexOf('async function undoCenter('));
const profile = { schema: 'zelux.servo-maintenance/v1', available: true, joints: [{ id: 7, name: 'hinge' }],
  target: 100, unit: 'ticks', position_min: 0, position_max: 199, capabilities: { center: true } };
const state = () => ({ servos: { maintenance: profile }, servo_session: { since: 1 } });
const declaredMap = { ...profile, profile_id: 'sim-hd1910', capabilities: { registers: true },
  joints: [{ id: 0, name: 'axis' }], register_map: 'feetech-sts-hd1910/v1' };
assert.equal(maintenanceView({ servos: { maintenance: declaredMap } }).operations.registers, true);
assert.equal(maintenanceView({ servos: { maintenance: { ...declaredMap, register_map: null } } }).operations.trim, false);
const centerContext = vm.createContext({ session: () => true, maintenanceView, confirmedCenter, maintenanceGeneration: 1 });
vm.runInContext(centerEntry, centerContext);
const centerCalls = [];
let centerConfirmations = 0;
await centerContext.centerServos({
  state,
  async run(name, args) {
    centerCalls.push([name, args.ids]);
    throw new Error('7 号舵机位置超出中位校准范围');
  },
  confirm() { centerConfirmations++; return true; },
}, [7]);
assert.deepEqual(centerCalls, [['servo.center_plan', [7]]]);
assert.equal(centerConfirmations, 0);
console.log('PASS: center preview failure uses the error-reporting command and stops before confirmation');

const other = { ...profile, profile_id: 'test-drive', position_min: -4, position_max: 8, target: 2,
  unit: 'mm', joints: [{ id: 68, name: 'rail' }, { id: 7, name: 'hinge' }],
  capabilities: { center: true, goal: true, restore: false, software_direction: false } };
const device = { servos: { maintenance: other }, servo_session: { since: 1 } };
const view = maintenanceView(device);
assert.deepEqual(view.position, { unit: 'mm', min: -4, max: 8, step: 'any' });
assert.deepEqual([...jointGroups(view.joints).values()].flat().map(j => j.id), [68, 7]);
assert.equal(view.model, false);
assert.equal(view.operations.pose, false);
assert.equal(view.operations.single_goal, true);
assert.equal(view.operations.restore, false);
const telemetry = { items: [{ id: 7, name: 'hinge', pos: 1 }], capabilities: { center: true } };
assert.equal(maintenanceView({ servos: telemetry }).operations.center, undefined, 'telemetry is read-only without a profile');
assert.equal(maintenanceView({ servos: { maintenance: { ...other, joints: [other.joints[0], other.joints[0]] } } }).available, false);
const native = { ...other, layout_id: 'microduck-15', target: 2048, ticks_per_turn: 4096, unit: 'ticks', position_max: 4095,
  joints: JOINTS.map(({id,key}) => ({ id, name: key })) };
assert.equal(maintenanceView({ servos: { maintenance: native } }).model, true);
const poseProfile = { ...native, capabilities: { goal: true, torque: true } };
const poseState = { servos: { maintenance: poseProfile }, servo_session: { since: 1 } };
assert.equal(maintenanceView(poseState).operations.pose, false, 'old agents must never receive the immediate pose command');
poseState.servos.capabilities = { feedback_pose: true };
assert.equal(maintenanceView(poseState).operations.pose, true);

const handler = source.slice(source.indexOf('const poseSelect ='), source.indexOf('const centerAllBtn ='));
let change, resolvePose;
const select = { options: [{}], setAttribute() {}, removeAttribute() {} };
const messages = [];
const poseCtx = { state: () => poseState, run(name, args, opts) {
  assert.equal(name, 'servo.pose');
  assert.equal(args.name, 'zero');
  assert.ok(opts.timeout > 120000);
  return new Promise(resolve => { resolvePose = resolve; });
} };
vm.runInNewContext(handler, { ctx: poseCtx, session: () => true, maintenanceView, pageCtx: poseCtx,
  el: { poseSelect: select }, paint: () => { select.disabled = false; },
  POSE_OPTIONS: [{ value: '', label: '选择官方姿势…' }, { value: 'zero', label: '官方零位' }],
  selectEl: (_, __, callback) => { change = callback; return select; },
  toast: (...args) => messages.push(args) });
for (const confirmed of [false, true]) {
  const before = messages.length;
  const pending = change('zero');
  assert.equal(select.disabled, true);
  assert.equal(messages.length, before, 'no arrival toast while hardware is moving');
  await change('zero'); // disabled duplicate cannot enqueue another movement
  resolvePose({ confirmed });
  await pending;
  assert.equal(messages.at(-1)[1], confirmed ? 'ok' : 'warn');
  assert.equal(select.disabled, false);
}
assert.equal(maintenanceView({ servos: { maintenance: { ...native, joints: [...native.joints].reverse() } } }).model, true);
assert.equal(maintenanceView({ servos: { maintenance: { ...native, ticks_per_turn: 8192 } } }).model, false);
assert.equal(maintenanceView({ servos: { maintenance: { ...native, joints: native.joints.map(j => ({ ...j, name: 'other' })) } } }).model, false);

const robot = { telemetry: { source: 'robotd.robot.state', fresh: true }, state: { joints: JOINTS.map((_, i) => i / 10) } };
const idle = { robot, servos: { items: [{ id: 20, pos: 3000 }] } };
const previewOf = (state, online = true) => servoPreviewState(state, online, maintenanceView(state));
assert.deepEqual(previewOf({}), {}, 'show the neutral model while awaiting the first sample');
assert.equal(previewOf(idle).robot, robot, 'show measured pose before taking the bus');
assert.equal(previewOf(idle).servos, undefined, 'released register samples must never pose the idle CAD');
assert.deepEqual(maintenanceView(idle).operations, {}, 'preview cannot grant maintenance permissions');
assert.deepEqual(previewOf(idle, false), {}, 'disconnected frames use the neutral reference');
assert.deepEqual(previewOf({ ...idle, robot: { ...robot, telemetry: { ...robot.telemetry, fresh: false } } }), {});
assert.deepEqual(previewOf({ ...idle, robot: { ...robot, state: { joints: [NaN] } } }), {});
const leased = { ...idle, servo_session: { since: 1 }, servos: { maintenance: native } };
assert.equal(previewOf(leased), leased, 'validated maintenance can pose the CAD from device register feedback');
assert.equal(previewOf({ ...leased, servos: { maintenance: other } }), null, 'incompatible layout overrides ambient telemetry');
assert.equal(previewOf({ ...idle, servos: { maintenance: other } }), null);
assert.equal(previewOf(idle).robot, robot, 'the live preview resumes after release');

const rows = [{ id: 7, name: 'hinge', pos: 1, target: 2, diff_deg: 32 }, { id: 68, name: 'rail', pos: -3, target: 2 }];
const plan = { plan_id: 'bound-to-device-session', unit: 'mm', target: 2, rows, warning_deg: 30 };
for (const bad of [{ ...plan, plan_id: '' }, { ...plan, rows: [] }, { ...plan, rows: [rows[0], rows[0]] },
  { ...plan, target: 2048 }, { ...plan, unit: 'ticks' }, { ...plan, rows: [rows[0], { ...rows[1], id: 15 }] }]) {
  assert.throws(() => confirmedCenter(bad, [68,7], view));
}
const previewCalls = [], notices = [], errors = [];
let outcome = true, returnedPlan = plan;
const page = { state: () => device, confirm: async dlg => { notices.push(dlg.message); return outcome; },
  run: async (name, args) => { previewCalls.push([name, args]); return name === 'servo.center_plan' ? returnedPlan : { centered: args.ids }; } };
const previewCtx = vm.createContext({ session: () => device.servo_session, maintenanceView, confirmedCenter,
  pageCtx: page, maintenanceGeneration: 1, readCache: new Map(), toast() {}, toastError: error => errors.push(error.message) });
vm.runInContext(centerEntry, previewCtx);
await previewCtx.centerServos(page, [68, 7]);
assert.deepEqual(Array.from(previewCalls.at(-1)[1].ids), [7, 68]);
assert.equal(previewCalls.at(-1)[1].plan_id, plan.plan_id);
assert.equal(previewCalls.at(-1)[1].confirm, true);
assert.match(notices[0], /1 → 2 mm/);
assert.match(notices[0], /1 颗偏差超过 30°/);
assert.doesNotMatch(notices[0], /2048/);
outcome = false;
returnedPlan = { ...plan, rows: [rows[0]] };
await previewCtx.centerServos(page, [7]);
assert.equal(previewCalls.at(-1)[0], 'servo.center_plan');
outcome = true;
returnedPlan = { ...plan, plan_id: '' };
await previewCtx.centerServos(page, [68, 7]);
assert.equal(previewCalls.at(-1)[0], 'servo.center_plan');
assert.equal(errors.length, 1);
console.log('PASS: alternate topology, device units and target, mechanical model gating, exact plan confirmation and cancellation');

// Repeated telemetry must keep the focused takeover action, not recreate it.
const paint = source.slice(source.indexOf('function paintTakeover'), source.indexOf('async function take'));
assert.ok(paint);
const makeNode = () => ({ textContent: '', disabled: false });
let replacements = 0;
const el = { takeover: { replaceChildren() { replacements += 1; } } };
const dom = vm.createContext({ el, h: makeNode, btn: makeNode, icon: makeNode, release() {}, take() {} });
vm.runInContext(paint, dom);
for (let i = 0; i < 100; i += 1) dom.paintTakeover({}, null, true, {dirty: i});
assert.equal(replacements, 1);
const original = el.takeoverAction;
dom.paintTakeover({}, null, false, {});
assert.equal(el.takeoverAction, original);
assert.equal(original.disabled, true);
dom.paintTakeover({}, {online: 15, holding: 3}, true, {}, { joints: Array(15) });
assert.equal(replacements, 2);
console.log('PASS: stable takeover DOM across 100 telemetry updates');

const sliderCode = source.slice(source.indexOf('function sendSliderGoal'), source.indexOf('function servoSlider'));
const sliderCalls = [];
let finishFirst;
const sliderContext = vm.createContext({
  sliderQueue: new Map(), sliderLastSent: new Map(), maintenanceGeneration: 0,
  performance: { now: () => 100000 }, window: { setTimeout: (fn) => { queueMicrotask(fn); } },
  pageCtx: { run: async (_name, args) => {
    sliderCalls.push(args);
    if (sliderCalls.length === 1) await new Promise((resolve) => { finishFirst = resolve; });
  } },
});
vm.runInContext(sliderCode, sliderContext);
sliderContext.sendSliderGoal(20, 2100);
sliderContext.sendSliderGoal(20, 2200);
sliderContext.sendSliderGoal(20, 2300, true);
assert.equal(sliderCalls.length, 1, 'at most one request may be in flight per joint');
finishFirst();
await new Promise((resolve) => setImmediate(resolve));
assert.equal(sliderCalls.length, 2);
assert.equal(sliderCalls[1].pos, 2300, 'intermediate values coalesce but the final target is delivered');
console.log('PASS: slider backpressure and final-target delivery');
