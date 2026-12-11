import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../js/pages/pad.js', import.meta.url), 'utf8');
const calls = [];
let resolveRequest;
const context = vm.createContext({
  toast: () => {},
  clearInterval: () => {},
  document: { hidden: false, hasFocus: () => true },
});
vm.runInContext(source.replace(/import\s*\{[\s\S]*?\}\s*from\s*'[^']+';/g, '')
  .replace(/export /g, ''), context);
context.fakeContext = { cmd: (method, args) => {
  calls.push({ method, args });
  return new Promise(resolve => { resolveRequest = resolve; });
}};
const run = code => vm.runInContext(code, context);
run('ctxRef = fakeContext');
const pending = run('tapKey("start")');
await run('tapKey("start")');
assert.equal(calls.length, 1, 'repeated press must not duplicate initialization');
assert.equal(calls[0].method, 'pad.op');
assert.equal(calls[0].args.op, 'init');
assert.equal(calls[0].args.ground_recovery, true);
assert.equal(run('leaseGeneration'), null);
resolveRequest({ accepted: true });
await pending;
assert.equal(run('initPending'), false);
assert.equal(run('leaseGeneration'), null, 'init must not acquire a driving lease');
context.fakeContext.state = () => ({pad: {armed: true}});
run('leaseGeneration = 7');
await run('tapKey("start")');
assert.equal(calls.length, 1, 'running policy must stop before initializing');
context.fakeContext.state = () => ({pad: {armed: false}});
context.fakeContext.run = async (method, args) => {
  assert.equal(args.op, 'control');
  assert.equal(args.on, false);
  return {drive_state: 'off'};
};
const again = run('tapKey("start")');
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(calls.length, 2, 'initialization automatically releases an idle page lease');
resolveRequest({accepted: true});
await again;
assert.equal(run('leaseGeneration'), null);
assert.ok(source.includes(".textContent = 'START'"));
assert.ok(!source.includes("['start', 'Options']"));

// The controller announces phases on robot.state; RPC acceptance alone never unlocks walking.
const state = {sys: {backend: 'linux'}, robot: {telemetry: {fresh: true}, state: {execution: {}}},
  pad: {armed: false, drive_generation: 12}};
context.fakeContext.state = () => state;
context.fakeContext.link = {online: true};
const recovery = {request_id: 42, phase: 'assessing', walk_ready: false};
state.robot.state.execution.ground_recovery = recovery;
run('legacyHome = false; requestedStand = 42; leaseGeneration = 12');
for (const phase of ['assessing', 'recovering', 'confirming', 'failed', 'idle']) {
  recovery.phase = phase;
  assert.equal(run('standView(fakeContext.state()).canWalk'), false);
  await run('walk(true)');
}
// Replay an unrecognized start followed by fresh upright measurements. Only a new
// confirmed request can enable walking; the current angle explains how to retry.
Object.assign(recovery, {phase: 'failed', posture: 'unknown', reason: 'this starting posture has no verified ground recovery'});
state.robot.state.safety = {gravity: [0.023, 0.021, -0.9995]};
state.imu = {management: {ready: true, sensor: {consecutive_stale_blocks: 0}}};
const view = () => run('standView(fakeContext.state())');
assert.match(view().text, /当前躯干倾角 1\.8°/);
assert.doesNotMatch(view().text, /请让躯干直立/);
recovery.reason = 'no ground recovery posture is enabled';
assert.match(view().text, /尚未启用倒地自动起身/);
assert.equal(view().canWalk, false);
recovery.reason = 'this starting posture has no verified ground recovery';
assert.equal(view().canWalk, false);
const beforeRetry = calls.length;
await run('walk(true)');
assert.equal(calls.length, beforeRetry);
state.imu.management.sensor.consecutive_stale_blocks = 1;
assert.doesNotMatch(view().text, /1\.8°/);
state.imu.management.sensor.consecutive_stale_blocks = 0;
state.robot.state.safety.gravity = [0, 0, 0];
assert.doesNotMatch(view().text, /当前躯干倾角/);
state.robot.state.safety.gravity = [0.023, 0.021, -0.9995];
context.fakeContext.store = {get: key => key === 'stAt' ? Date.now() - 1500 : true};
assert.doesNotMatch(view().text, /1\.8°/);
delete context.fakeContext.store;
delete recovery.reason;
recovery.phase = 'standing'; recovery.walk_ready = true;
assert.equal(run('standView(fakeContext.state()).canWalk'), true);
assert.equal(run('standView(null).canWalk'), false);
context.fakeContext.store = {get: key => key === 'stAt' ? Date.now() - 1500 : true};
assert.equal(run('standView(fakeContext.state()).canWalk'), false, 'a frozen browser snapshot cannot enable walking');
delete context.fakeContext.store;
run('requestedStand = null');
assert.equal(run('standView(fakeContext.state()).canWalk'), false, 'another request cannot be reused');
assert.match(view().text, /发起起身的手柄页/);
state.pad.drive_generation = null;
assert.match(view().text, /本页重新点「站起来」/);
run('requestedStand = 42');
state.pad.drive_generation = 13;
assert.match(view().text, /发起起身的手柄页/);
assert.equal(view().canWalk, false);
state.pad.drive_generation = 12;
recovery.walk_ready = false; recovery.reason = 'walking requires a loaded HD1910 walking policy at 50 Hz';
assert.match(run('standView(fakeContext.state()).text'), /50 Hz 的 HD1910 行走策略/);
assert.equal(run('standView(fakeContext.state()).canWalk'), false);
recovery.walk_ready = true;
state.robot.telemetry.fresh = false;
assert.equal(run('standView(fakeContext.state()).canWalk'), false);
state.robot.telemetry.fresh = true;
recovery.request_id = 43;
assert.equal(run('standView(fakeContext.state()).canWalk'), false);
recovery.request_id = 42;
let policy;
context.fakeContext.run = async (name, args) => { policy = args; return {drive_state:'owned'}; };
await run('walk(true)');
assert.equal(policy.stand_request_id, 42);
assert.equal(run('timer'), 0);
delete state.robot.state.execution.ground_recovery;
run('leaseGeneration = null; requestedStand = null; legacyHome = false');
assert.equal(run('standView(fakeContext.state()).canWalk'), false);
run('legacyHome = true');
assert.match(run('standView(fakeContext.state()).text'), /人工确认/);
state.robot.state.execution.ground_recovery = {phase: 'idle', request_id: 0};
assert.match(run('standView(fakeContext.state()).text'), /人工确认/, 'legacy agent with new controller');
state.robot.state.execution.ground_recovery.phase = 'recovering';
assert.equal(run('standView(fakeContext.state()).canWalk'), false);
delete state.robot.state.execution.ground_recovery;
state.robot.telemetry.fresh = false;
assert.equal(run('standView(fakeContext.state()).canWalk'), false);

const rejected = run('tapKey("start")');
resolveRequest({accepted: true, lease_generation: 12, ground_recovery: {
  request_id: 45, phase: 'failed', reason: 'no fresh joint feedback; check the servo bus'}});
await rejected;
assert.match(run('standView(fakeContext.state()).text'), /检查舵机总线/, 'keep the failure even without robot.state');
state.imu = {management: {available: true, execution: {ground_recovery: {phase: 'standing', request_id: 45, walk_ready: true}}}};
assert.equal(run('standView(fakeContext.state()).canWalk'), false, 'health snapshot cannot authorize movement');
state.imu.management.execution.ground_recovery = {phase: 'failed', request_id: 45, reason: 'ground recovery timed out'};
assert.match(run('standView(fakeContext.state()).text'), /起身超时/);

// A delayed stand acknowledgement after page blur releases just the returned lease.
state.robot.telemetry.fresh = true;
context.fakeContext.cmd = (name, args) => {
  if (args.op === 'control') { calls.push({method:name,args}); return Promise.resolve({}); }
  return new Promise(resolve => { resolveRequest = resolve; });
};
const late = run('tapKey("start")');
run('suspendDriving()');
resolveRequest({accepted:true, ground_recovery:{request_id:420}, lease_generation:14});
await late;
assert.equal(calls.at(-1).args.op,'control');
assert.equal(calls.at(-1).args.lease_generation,14);
assert.equal(run('leaseGeneration'),null);
console.log('Virtual Start initialization checks passed');
