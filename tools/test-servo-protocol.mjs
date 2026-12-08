import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const source = readFileSync(new URL('../js/pages/servos.js', import.meta.url), 'utf8');
assert.ok(source.includes("btn('舵机协议'"));
const workflow = source.slice(source.indexOf('let protocolBusy'), source.indexOf('const directionJobs'));
const calls = [], messages = [], errors = [];
const all = node => [node, ...(node.children || []).flatMap(all)];
const context = vm.createContext({ h: (tag, attrs, ...children) => ({ tag, attrs, children, value: '' }),
  setTimeout: resolve => resolve(),
  toast: (...args) => messages.push(args), toastError: error => errors.push(error) });
vm.runInContext(workflow, context);
const catalog = [
  { value: 'feetech-sts', label: 'STS' }, { value: 'dynamixel2', label: 'Dynamixel' },
  { value: 'third-bus', label: 'Discovered protocol' },
];
let status = { schema: 'zelux.servo-protocol/v1', runtime: 'feetech-sts', saved: 'feetech-sts', options: catalog };
let confirmed = true, target = 'dynamixel2';
const page = { cmd: async (...args) => { calls.push(args); return status; },
  run: async (...args) => { calls.push(args); return { ...status, saved: target,
    pending_restart: true, restart_supported: true, instance_id: 'old' }; },
  confirm: async options => {
    if (!options.body) return false; // Save never implicitly authorizes a restart.
    all(options.body).find(n => n.tag === 'select').value = target; return confirmed;
  } };
await context.configureProtocol(page);
assert.equal(calls.at(-1)[0], 'servo.protocol');
assert.equal(calls.at(-1)[1].protocol, 'dynamixel2');
assert.equal(calls.at(-1)[1].expected, 'feetech-sts');
assert.equal(calls.at(-1)[1].confirmed, true);
assert.ok(messages.at(-1)[0].includes('当前总线未切换'));
confirmed = false;
await context.configureProtocol(page);
assert.equal(calls.at(-1)[1].action, 'status', 'cancel must not write');
confirmed = true; target = 'feetech-sts';
await context.configureProtocol(page);
assert.equal(calls.at(-1)[1].action, 'status', 'unchanged choice must not write');
target = 'third-bus';
await context.configureProtocol(page);
assert.equal(calls.at(-1)[1].protocol, 'third-bus');
status.options = catalog.map(o => ({ ...o, disabled: o.value === target }));
await context.configureProtocol(page);
assert.equal(calls.at(-1)[1].action, 'status', 'disabled capability cannot be submitted');
status = {};
await context.configureProtocol(page);
assert.equal(calls.at(-1)[1].action, 'status', 'missing capability must not guess');
assert.equal(errors.length, 1);
assert.ok(!calls.some(([name, args]) => name === 'servo.bus' || args.action === 'restart'));

status = { schema: 'zelux.servo-protocol/v1', daemon_running: false, runtime: null,
  saved: 'dynamixel2', pending_start: true, pending_restart: false, options: catalog };
confirmed = true; target = 'feetech-sts';
await context.configureProtocol({ ...page,
  run: async (...args) => { calls.push(args); return { ...status, saved: target }; } });
assert.equal(calls.at(-1)[1].action, 'save');
assert.equal(calls.at(-1)[1].protocol, 'feetech-sts');
assert.ok(messages.at(-1)[0].includes('下次启动生效'));
assert.ok(!calls.some(([name, args]) => name === 'servo.bus' || ['start', 'restart'].includes(args.action)),
  'offline save never starts or restarts robotd');
assert.equal(errors.length, 1, 'offline runtime=null is a supported state');

const pending = { schema: 'zelux.servo-protocol/v1', runtime: 'feetech-sts', saved: 'dynamixel2',
  pending_restart: true, restart_supported: true, instance_id: 'old' };
let polls = 0;
const restartCalls = [];
const restartPage = {
  confirm: async options => { assert.equal(options.okText, '安全重启 robotd'); return true; },
  cmd: async () => { polls += 1; return polls <= 2 ? pending : { ...pending,
    instance_id: 'new', runtime: 'dynamixel2', pending_restart: false }; },
  run: async (...args) => { restartCalls.push(args); return { restart_requested: true }; },
};
await context.restartProtocol(restartPage, pending);
assert.equal(restartCalls.length, 1);
assert.equal(restartCalls[0][1].action, 'restart');
assert.equal(restartCalls[0][1].expected, 'dynamixel2');
assert.equal(restartCalls[0][1].instance_id, 'old');
assert.equal(restartCalls[0][1].supported, true);
assert.ok(messages.at(-1)[0].includes('协议已生效'));
await assert.rejects(context.restartProtocol({ ...restartPage,
  cmd: async () => ({ ...pending, saved: 'feetech-sts' }) }, pending), /已变化/);
assert.equal(restartCalls.length, 1, 'stale status must not restart');
await context.restartProtocol({ ...restartPage, confirm: async () => false }, pending);
assert.equal(restartCalls.length, 1, 'cancel must not restart');
await assert.rejects(context.restartProtocol({ ...restartPage, cmd: async () => pending }, pending), /尚未确认/);
await assert.rejects(context.restartProtocol({ ...restartPage, cmd: async () => ({ ...pending,
  instance_id: 'unexpected', runtime: 'feetech-sts' }) }, pending), /已变化/);
console.log('PASS: protocol selection, explicit restart, stale/cancel rejection and new-process verification');
