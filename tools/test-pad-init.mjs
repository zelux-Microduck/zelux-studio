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
console.log('Virtual Start initialization checks passed');
