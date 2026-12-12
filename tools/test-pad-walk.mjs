import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../js/pages/pad.js', import.meta.url), 'utf8');
for (const label of ['启动驾驶', '退出驾驶', '接管遥控', '退出遥控', '启动策略', '停止策略']) {
  assert.ok(!source.includes(`btn('${label}'`), `obsolete manual lifecycle button: ${label}`);
}
for (const label of ['站起来', '开始走', '停止行走']) assert.ok(source.includes(`btn('${label}'`));

function fixture() {
  const calls = [];
  const toasts = [];
  const context = vm.createContext({document: {hidden: false, hasFocus: () => true},
    toast: (...args) => toasts.push(args), setInterval: () => 1, clearInterval: () => {}});
  vm.runInContext(source.replace(/import\s*\{[\s\S]*?\}\s*from\s*'[^']+';/g, '')
    .replace(/export /g, ''), context);
  context.ctx = {link: {online: true}, state: () => ({sys: {backend: 'sim'}, pad: {seq: 0}}),
    run: async (method, args) => {
      calls.push(args);
      return {drive_state: args.op === 'control' ? 'owned' : args.on ? 'ready' : 'owned', lease_generation: 7};
    }, cmd: async (method, args) => { calls.push(args); return {accepted: true}; }};
  const run = code => vm.runInContext(code, context);
  run('ctxRef = ctx');
  return {context, calls, run, toasts};
}

{
  const {calls, run} = fixture();
  await run('walk(true)');
  assert.equal(calls[0].op, 'control', 'start walk acquires ownership internally');
  assert.notEqual(calls[0].force, true, 'start walk must not silently steal another page');
  assert.equal(calls[1].op, 'policy');
  assert.equal(calls[1].on, true);
  assert.equal(run('timer'), 1);
  calls.length = 0;
  await run('walk(false)');
  assert.equal(calls.length, 1, 'stop does not need a second ownership acquisition');
  assert.equal(calls[0].op, 'policy');
  assert.equal(calls[0].on, false);
  assert.equal(run('leaseGeneration'), 7, 'stop policy does not release page ownership');
  assert.equal(run('timer'), 0);
  calls.length = 0;
  run('suspendDriving()');
  assert.equal(calls[0].op, 'control');
  assert.equal(calls[0].on, false);
  assert.equal(run('leaseGeneration'), null);
}
{
  const {calls, run} = fixture();
  await run('walk(false)');
  assert.equal(calls[0].op, 'control', 'stop can safely acquire an unowned robot');
  assert.equal(calls[1].op, 'policy');
  assert.equal(calls[1].on, false, 'stop must never enable a policy');
  assert.equal(run('timer'), 0);
}
{
  const {context, calls, run} = fixture();
  context.ctx.run = async (method, args) => { calls.push(args); throw new Error('other page owns control'); };
  await run('walk(true)');
  assert.equal(calls.length, 1, 'failed acquisition must not enable policy');
  assert.equal(run('timer'), 0);
}
{
  const {context, calls, run} = fixture();
  let finish;
  context.ctx.run = (method, args) => {
    calls.push(args);
    return new Promise(resolve => { finish = resolve; });
  };
  const pending = run('walk(true)');
  run('suspendDriving()');
  finish({drive_state: 'owned', lease_generation: 8});
  await pending;
  assert.ok(!calls.some(args => args.op === 'policy'), 'departure during acquisition must cancel policy start');
  assert.equal(calls.at(-1).op, 'control');
  assert.equal(calls.at(-1).on, false);
  assert.equal(run('timer'), 0);
}
{
  const {context, run, toasts} = fixture();
  run('leaseGeneration = 7; timer = 1');
  context.ctx.run = async () => ({drive_state: 'owned', warning: '策略已关闭；仍存在执行故障：feedback unavailable'});
  await run('walk(false)');
  assert.match(toasts.at(-1)[0], /策略已关闭.*feedback unavailable/);
  assert.equal(toasts.at(-1)[1], 'warn', 'residual fault is a warning, not a failed stop');
  assert.equal(run('timer'), 0);
  assert.equal(run('leaseGeneration'), 7);
}
{
  const {calls, run} = fixture();
  run('leaseGeneration = 7');
  await run("tapKey('a')");
  assert.equal(calls.at(-1).op, 'key');
  assert.equal(calls.at(-1).key, 'a');
  assert.equal(calls.at(-1).lease_generation, 7, 'skill keys carry the active page lease');
  assert.ok(source.includes("{ op: 'key', key, down, lease_generation: leaseGeneration }"),
    'held pointer keys must carry the same lease as taps');
}
{
  const {context, calls, run} = fixture();
  const execution = {state: 'fault', policy_enabled: false, fault: 'walk IMU feedback timed out',
    ground_recovery: {phase: 'standing', walk_ready: true, request_id: 9}};
  const st = {robot: {telemetry: {fresh: true}, state: {execution}}, pad: {armed: true, drive_generation: 7}};
  context.ctx.state = () => st;
  run('leaseGeneration = 7; requestedStand = 9');
  const view = () => run('standView(ctx.state())');
  assert.match(view().text, /反馈未及时恢复.*先点「停止行走」/);
  assert.equal(view().canWalk, false);
  await run('walk(true)');
  assert.equal(calls.length, 0);
  await run('walk(false)');
  assert.equal(calls.at(-1).on, false);
  st.pad.armed = false;
  execution.fault = 'walk IMU recovered outside upright range';
  assert.match(view().text, /机身倾斜过大.*「站起来」/);
  assert.doesNotMatch(view().text, /「停止行走」/);
  st.robot.telemetry.fresh = false;
  assert.equal(view().walkFault, undefined);
  st.imu = {management: {available: true, age_s: 0.2, execution}};
  assert.equal(view().walkFault, true, 'current health still explains a stop after joint frames cease');
  st.imu.management.age_s = 2;
  assert.equal(view().walkFault, undefined);
}
console.log('PASS: walk/stop ownership, IMU fault reporting and leased skill keys');
