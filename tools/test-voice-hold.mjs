import assert from 'node:assert/strict';
import { voiceHold } from '../js/voice-hold.js';

for (const action of ['release', 'cancel', 'reconnect', 'rejected']) {
  const calls = [];
  let ack, reject;
  const ctx = { link: { online: true, ws: {} }, state: () => ({ ai: { capture: { version: 1 } } }),
    run: (_, args) => { calls.push(args); return args.on ? new Promise((yes, no) => {
      ack = yes; reject = no;
    }) : Promise.resolve(); } };
  const hold = voiceHold(ctx);
  hold.start();
  hold.start();
  const done = hold.finish(action === 'cancel');
  await hold.finish(true);
  if (action === 'reconnect') ctx.link.ws = {};
  if (action === 'rejected') reject(new Error('busy')); else ack();
  await done;
  assert.equal(calls.length, ['rejected', 'reconnect'].includes(action) ? 1 : 2);
  if (calls.length === 2) {
    assert.match(calls[0].request_id, /^[a-f0-9]{32}$/);
    assert.equal(calls[1].request_id, calls[0].request_id);
    assert.equal(!!calls[1].cancel, action === 'cancel');
  }
}
console.log('Voice press, release, cancellation and reconnect checks passed');
