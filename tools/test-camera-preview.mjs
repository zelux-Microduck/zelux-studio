import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../js/pages/camera.js', import.meta.url), 'utf8');
const calls = [];
const timers = [];
let resolveFrame;
const context = vm.createContext({
  document: { hidden: false },
  setTimeout: fn => { timers.push(fn); return timers.length; },
  clearTimeout: () => {},
  paint: () => {},
});
vm.runInContext(source.replace(/import\s*\{[\s\S]*?\}\s*from\s*'[^']+';/g, '').replace(/export /g, ''), context);
context.fakeContext = { link: { online: true }, run: (name, args) => {
  calls.push({ name, args });
  return new Promise(resolve => { resolveFrame = resolve; });
}};
vm.runInContext("paint = () => {}; ctxRef = fakeContext; el = {previewBtn:{}}; togglePreview();", context);
assert.equal(calls.length, 1);
assert.equal(calls[0].args.op, 'preview');
vm.runInContext('stopPreview(); ctxRef = null; el = {};', context);
resolveFrame({ url: '/api/camera/preview' });
await new Promise(resolve => setImmediate(resolve));
assert.equal(timers.length, 0, 'late completion must not restart preview after unmount');
console.log('camera preview lifecycle: PASS');
