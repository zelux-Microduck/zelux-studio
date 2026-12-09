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
let notify, linkChanged;
let vision = { camera: 'unknown' };
const ctx = {
  link: { online: true, onStatus(fn) { linkChanged = fn; fn(); return () => { linkChanged = null; }; } },
  state: () => ({ vision }),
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
const ask = find(n => n.tagName === 'button' && n.textContent === '问');
const enroll = find(n => n.tagName === 'button' && n.textContent.includes('录入主人'));
assert.ok(calls.some(c => c.args.op === 'status'));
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

vision.preview_available = false;
notify();
assert.equal(preview.disabled, true);
assert.equal(snapshot.disabled, false);
assert.ok(root.textContent.includes('当前摄像头不支持连续预览'));
vision = { camera: 'unknown', preview_available: true, snapshot_available: false };
notify();
assert.equal(snapshot.disabled, true);
assert.equal(ask.disabled, true);
assert.equal(enroll.disabled, true);
assert.equal(preview.disabled, false);
vision = { camera: 'unknown' }; // driver predates capability fields
notify();
click(); running();
assert.equal(ask.disabled, true);
assert.equal(enroll.disabled, true);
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
linkChanged(); stopped();
click(); stopped();
ctx.link.online = true;
linkChanged();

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
assert.equal(linkChanged, null, 'unmount must unsubscribe from connection changes');
unmountedError();
await flush();
assert.equal(messages.filter(m => m[1] === 'error').length, 1);
root = camera.page(ctx);
camera.mount(ctx);
await flush();
assert.equal(listeners.size, 1);
let resolveOldShot, resolveNewShot;
ctx.run = () => new Promise(resolve => { resolveOldShot = resolve; });
const oldShot = find(n => n.tagName === 'button' && n.textContent.includes('拍一张')).events.click();
camera.unmount();
root = camera.page(ctx); // the app shell shares the same ctx across mounts
camera.mount(ctx);
ctx.run = () => new Promise(resolve => { resolveNewShot = resolve; });
const newButton = find(n => n.tagName === 'button' && n.textContent.includes('拍一张'));
const newShot = newButton.events.click();
resolveOldShot({ name: 'retired.png', url: '/api/shots/retired.png' });
await oldShot;
assert.equal(newButton.disabled, true, 'old completion must not unlock new capture');
assert.equal(find(n => n.tagName === 'img').src, null);
resolveNewShot({ name: 'current.png', url: '/api/shots/current.png' });
await newShot;
assert.equal(newButton.disabled, false);
assert.match(find(n => n.tagName === 'img').src, /current\.png/);
camera.unmount();
assert.equal(listeners.size, 0);
console.log('PASS: real camera page MJPEG start/stop, errors, stale events, visibility, disconnect, snapshot and remount');
