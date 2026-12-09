import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../js/pad-buttons.js', import.meta.url), 'utf8');
const { bindPadButtons } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const listeners = new Map();
const calls = [];
let enabled = true;
let fail = false;
const classes = new Set();
const node = {
  dataset: { key: 'dpad_up' },
  classList: { add: key => classes.add(key), remove: key => classes.delete(key) },
  hasAttribute() { return false; }, setAttribute() {}, setPointerCapture() {}, closest() { return this; },
};
const root = {
  querySelectorAll: () => [node],
  addEventListener: (name, handler) => listeners.set(name, handler),
  removeEventListener: name => listeners.delete(name),
};
const controls = bindPadButtons(root, async (key, down) => {
  calls.push([key, down]);
  if (fail && down) throw new Error('refused');
}, () => enabled);
const fire = (type, extras = {}) => listeners.get(type)({
  target: node, pointerId: 1, button: 0, preventDefault() {}, ...extras,
});
fire('pointerdown');
assert.deepEqual(calls, [['dpad_up', true]], 'pointerdown must remain held until an up/cancel edge');
fire('pointerdown', { pointerId: 2 });
assert.equal(calls.length, 1, 'multiple fingers press one logical button once');
fire('pointerup');
assert.equal(calls.length, 1, 'remaining finger still holds the button');
fire('lostpointercapture', { pointerId: 2 });
assert.deepEqual(calls.at(-1), ['dpad_up', false]);
assert.equal(classes.size, 0);
fire('keydown', { code: 'Space', repeat: false });
const count = calls.length;
fire('keydown', { code: 'Space', repeat: true });
assert.equal(calls.length, count, 'key repeat must not retrigger actions');
fire('blur');
assert.deepEqual(calls.at(-1), ['dpad_up', false]);
fire('keydown', { code: 'Enter', repeat: false });
fire('keyup', { code: 'Enter' });
assert.deepEqual(calls.at(-1), ['dpad_up', false]);
fire('pointerdown');
controls.reset();
assert.deepEqual(calls.at(-1), ['dpad_up', false], 'page blur/unmount must release all held keys');
enabled = false;
const disabledCount = calls.length;
fire('pointerdown');
assert.equal(calls.length, disabledCount);
enabled = true;
fail = true;
fire('pointerdown');
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(classes.size, 0, 'rejected action must not leave a key visually pressed');
assert.deepEqual(calls.at(-1), ['dpad_up', false]);
controls.dispose();
assert.equal(listeners.size, 0);
console.log('PASS: virtual button hold, multi-pointer release, keyboard, focus cleanup and rejection');
