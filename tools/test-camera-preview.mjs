import assert from 'node:assert/strict';

// Exercise the real page and UI helpers, including the image element. The old
// fixture injected only a button and asserted the retired snapshot-polling API.
class Element {
  constructor(tag = '') {
    this.tagName = tag; this.children = []; this.events = {}; this.style = {};
    this.attributes = {}; this.className = ''; this.disabled = false;
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  addEventListener(name, fn) { this.events[name] = fn; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; }
  set textContent(value) { this.text = String(value); this.children = []; }
  get textContent() { return (this.text || '') + this.children.map(n => n.textContent).join(''); }
  get hidden() { return 'hidden' in this.attributes; }
  set hidden(value) { if (value) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get src() { return this.getAttribute('src'); }
  set src(value) { this.setAttribute('src', value); }
}
globalThis.Node = Element;
const listeners = new Map();
globalThis.document = {
  hidden: false,
  createElement: tag => new Element(tag),
  createElementNS: (_, tag) => new Element(tag),
  createTextNode: value => { const node = new Element('#text'); node.textContent = value; return node; },
  addEventListener: (name, fn) => listeners.set(name, fn),
  removeEventListener: (name, fn) => { if (listeners.get(name) === fn) listeners.delete(name); },
};
const camera = await import('../js/pages/camera.js');
const calls = [], messages = [];
let notify;
const ctx = {
  link: { online: true }, state: () => ({ vision: { camera: 'unknown' } }),
  store: { subscribe(fn) { notify = fn; return () => { notify = null; }; } },
  cmd: async (name, args) => { calls.push({ name, args }); return { items: [] }; },
  run: async (name, args) => {
    calls.push({ name, args });
    return { url: '/api/shots/example.png', name: 'example.png' };
  },
  toast: (...args) => messages.push(args),
};
const all = node => [node, ...node.children.flatMap(all)];
const flush = () => new Promise(resolve => setImmediate(resolve));
let root = camera.page(ctx);
camera.mount(ctx);
await flush();
const find = predicate => all(root).find(predicate);
const image = find(n => n.tagName === 'img');
const placeholder = find(n => n.className === 'cam-placeholder');
const preview = find(n => n.tagName === 'button' && n.textContent === '开始实时预览');
const snapshot = find(n => n.tagName === 'button' && n.textContent.includes('拍一张'));
const click = () => preview.events.click();
const stopped = () => {
  assert.equal(image.src, null, 'stop must disconnect the HTTP stream');
  assert.equal(image.onerror, null);
  assert.equal(image.hidden, true);
  assert.equal(placeholder.hidden, false);
  assert.equal(preview.textContent, '开始实时预览');
};
const running = () => {
  assert.match(image.src, /^\/api\/camera\/stream\?t=\d+$/);
  assert.equal(image.hidden, false);
  assert.equal(placeholder.hidden, true);
  assert.equal(snapshot.disabled, true);
  assert.equal(preview.textContent, '停止预览');
};

click(); running();
assert.ok(!calls.some(c => c.args.op === 'preview'), 'no legacy snapshot polling');
const staleError = image.onerror;
click(); stopped();
assert.equal(snapshot.disabled, false);
staleError();
assert.equal(messages.length, 0, 'stopped stream error must not toast');
click(); running();
staleError(); running();
assert.equal(messages.length, 0, 'old error must not stop a newer stream');
image.onerror(); stopped();
assert.equal(messages.length, 1, 'active stream error must be reported');

click(); running();
document.hidden = true;
listeners.get('visibilitychange')(); stopped();
click(); stopped();
document.hidden = false;
click(); running();
ctx.link.online = false;
notify(); stopped();
click(); stopped();
ctx.link.online = true;
notify();

await snapshot.events.click();
await flush();
assert.match(image.src, /^\/api\/shots\/example.png\?t=/);
assert.equal(placeholder.hidden, true);
click(); running();
click(); stopped();
assert.equal(placeholder.style.display, undefined, 'snapshot must not leave placeholder display:none');

click(); running();
const unmountedError = image.onerror;
camera.unmount(); stopped();
assert.equal(listeners.size, 0, 'unmount must remove visibility listener');
assert.equal(notify, null, 'unmount must unsubscribe from telemetry');
unmountedError();
await flush();
assert.equal(messages.filter(m => m[1] === 'error').length, 1);
root = camera.page(ctx);
camera.mount(ctx);
await flush();
assert.equal(listeners.size, 1);
camera.unmount();
assert.equal(listeners.size, 0);
console.log('PASS: real camera page MJPEG start/stop, errors, stale events, visibility, disconnect, snapshot and remount');
