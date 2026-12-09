import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { maintenanceView } from '../js/servo-maintenance.js';

const source = readFileSync(new URL('../js/pages/servos.js', import.meta.url), 'utf8');
const script = source.replace(/import\s*\{[\s\S]*?\}\s*from\s*'[^']+';/g, '').replace(/export /g, '');
function fixture() {
  const state = { servo_session: { since: 12 }, servos: { bus: 'taken', draft: { dirty: 1, ts: 324 },
    maintenance: { schema: 'zelux.servo-maintenance/v1', available: true, register_map: 'feetech-sts-hd1910/v1',
      capabilities: { registers: true }, joints: [{ id: 3, name: 'neck' }] } } };
  const preview = { ok: true, dry_run: true, changed: 1, diff: { 3: { before: { offset: 7 }, after: { offset: 8 } } } };
  const calls = [], dialogs = [];
  const ctx = {
    link: { online: true }, store: { get: key => key === 'frameFresh' }, state: () => state,
    async run(name, args) {
      assert.equal(name, 'servo.commit_draft');
      calls.push(args.dry_run ? 'preview' : 'write');
      return args.dry_run ? structuredClone(preview) : { ok: true };
    },
    async confirm(opts) { dialogs.push(opts); return true; },
  };
  const button = {};
  const env = vm.createContext({ ctx, button, maintenanceView, h: (...parts) => parts, toast() {} });
  vm.runInContext(script, env);
  vm.runInContext('pageCtx = ctx; el = { draftReviewBtn: button };', env);
  return { state, ctx, preview, calls, dialogs, env, review: () => env.reviewDraft(ctx) };
}

for (const disable of [
  x => { x.ctx.link.online = false; }, x => { x.state.servo_session = null; },
  x => { x.state.servos.bus = 'shared'; }, x => { x.state.servos.draft.dirty = 0; },
  x => { x.state.servos.maintenance.capabilities.registers = false; },
  x => { x.state.servos.maintenance.register_map = 'other'; },
  x => { x.ctx.store.get = () => false; },
]) {
  const x = fixture();
  disable(x);
  assert.equal(x.env.canReviewDraft(x.ctx, x.state, maintenanceView(x.state)), false);
  await x.review();
  assert.deepEqual(x.calls, []);
}

{
  const x = fixture();
  await x.review();
  assert.deepEqual(x.calls, ['preview', 'preview', 'write']);
  assert.equal(x.dialogs.length, 1);
  const body = JSON.stringify(x.dialogs[0].body);
  assert.match(body, /7 → 8/);
  assert.match(body, /主控标定档/);
  assert.match(body, /重写.*舵机寄存器/);
  assert.match(body, /无需再执行中位校准/);
}
for (const change of [
  x => { x.ctx.link.online = false; }, x => { x.state.servo_session.since++; },
  x => { x.state.servos.draft.ts++; }, x => { x.state.servos.draft.dirty = 0; },
  x => { x.ctx.store.get = () => false; },
  x => { vm.runInContext('unmount()', x.env); },
]) {
  const x = fixture();
  x.ctx.confirm = () => { change(x); return true; };
  await x.review();
  assert.deepEqual(x.calls, ['preview']);
}
{
  const x = fixture();
  x.ctx.confirm = () => false;
  await x.review();
  assert.deepEqual(x.calls, ['preview']);
}
{
  const x = fixture();
  x.ctx.confirm = () => { x.preview.diff[3].after.offset = 9; return true; };
  await x.review();
  assert.deepEqual(x.calls, ['preview', 'preview'], 'a newer device-side diff cannot be written');
}
{
  const x = fixture();
  let resolvePreview;
  x.ctx.run = () => new Promise(resolve => { resolvePreview = resolve; });
  const pending = x.review();
  await x.review();
  x.state.servos.draft.ts++;
  resolvePreview(x.preview);
  await pending;
  assert.equal(x.dialogs.length, 0, 'the draft changed while its first preview was pending');
}
console.log('PASS: explicit servo draft review, hardware-write notice, session and revision guards, cancel and leave');
