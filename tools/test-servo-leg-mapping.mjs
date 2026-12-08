import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../js/pages/servos.js', import.meta.url), 'utf8');
const workflow = source.slice(source.indexOf('const directionJobs'), source.indexOf('function sendSliderGoal'));
async function scenario({ supported = true, confirmed = true, safe = true, restartFails = false, reason = null } = {}) {
  const calls = [], messages = [], errors = [];
  let restarted = false;
  const status = () => supported ? {
    instance_id: restarted ? 'new-process' : 'old-process',
    saved: Array(15).fill(1), pending_restart: false,
    leg_mapping: { saved: restarted, runtime: restarted }, mapping_change_safe: safe,
    mapping_change_reason: reason,
  } : {};
  const page = {
    confirm: async () => confirmed,
    cmd: async (name, args) => { calls.push([name, args]); return status(); },
    run: async (name, args) => {
      calls.push([name, args]);
      if (args.action === 'restart') {
        if (restartFails) throw new Error('restart refused');
        restarted = true;
      }
    },
  };
  const context = vm.createContext({
    Set, Map, Promise, pageCtx: page, maintenanceGeneration: 0, sliderQueue: new Map(),
    h: () => ({}), session: () => true,
    setTimeout: callback => callback(),
    toast: (...args) => messages.push(args), toastError: error => errors.push(error.message),
  });
  vm.runInContext(workflow, context);
  await context.mirrorLegs(page);
  return { calls, messages, errors };
}
for (const options of [{ supported: false }, { confirmed: false }]) {
  const result = await scenario(options);
  assert.equal(result.calls.length, 1, 'unsupported/cancelled must not unload or save');
}
const result = await scenario();
assert.deepEqual(result.calls.filter(([name]) => name !== 'servo.direction').map(([name]) => name), ['servo.bus', 'relax']);
const save = result.calls.find(([, args]) => args.action === 'mirror_legs');
assert.equal(save[1].mirrored, true);
assert.equal(save[1].expected_mirrored, false);
assert.equal(result.calls.find(([, args]) => args.action === 'restart')[1].expected_leg_ids_mirrored, true);
assert.equal(result.messages.at(-1)[1], 'ok');
for (const options of [{ safe: false }, { restartFails: true }]) {
  const failure = await scenario(options);
  assert.equal(failure.errors.length, 1);
  assert.ok(!failure.messages.some(([, kind]) => kind === 'ok'));
  if (!options.safe && !options.restartFails) assert.ok(!failure.calls.some(([, args]) => args.action === 'mirror_legs'));
}
console.log('PASS: full leg mapping capability, cancellation, unload, CAS save, restart confirmation and failure workflow');
const blocked = await scenario({ safe: false, reason: 'confirmed torque OFF required; relax first' });
assert.ok(blocked.errors[0].includes('confirmed torque OFF required; relax first'));
assert.ok(!blocked.calls.some(([, args]) => ['mirror_legs', 'restart'].includes(args.action)));
const legacy = await scenario({ safe: false });
assert.ok(legacy.errors[0].includes('robotd 版本'));
