import assert from 'node:assert/strict';

class Element {
  constructor(tag = '') {
    this.tagName = tag; this.children = []; this.events = {}; this.style = {};
    this.dataset = {}; this.attributes = {}; this.value = ''; this.className = '';
    this.parentNode = null; this.disabled = false;
  }
  get firstChild() { return this.children[0] || null; }
  append(...nodes) { for (const node of nodes) { node.parentNode = this; this.children.push(node); } }
  set value(val) { this._value = String(val); }
  get value() { return this._value; }
  replaceChildren(...nodes) { this.children.forEach(node => { node.parentNode = null; }); this.children = []; this.append(...nodes); }
  addEventListener(name, fn) { this.events[name] = fn; }
  setAttribute(key, val) { this.attributes[key] = val; if (key === 'id') this.id = val; }
  set textContent(val) { this.text = String(val); this.children = []; }
  get textContent() { return (this.text || '') + this.children.map(x => x.textContent).join(''); }
  querySelectorAll(selector) {
    return all(this).slice(1).filter(node => selector.startsWith('#') ? node.id === selector.slice(1)
      : selector.startsWith('.') ? node.className.split(' ').includes(selector.slice(1)) : node.tagName === selector);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}
const all = node => [node, ...node.children.flatMap(all)];
globalThis.Node = Element;
globalThis.document = {
  createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag),
  createTextNode: text => { const node = new Element('#text'); node.textContent = text; return node; },
  getElementById: () => null,
};
globalThis.window = { confirm: () => true };
const fanPage = await import('../js/pages/fan.js');
const calls = [];
let notify;
const instance = { id: 'main', name: 'Main', driver_id: 'zelux.fan.radxa-pwm', enabled: true,
  pwm: { chip: 0, channel: 0 }, pwm_pin: 'legacy-pin', tach_gpio: 150,
  active_low: false, period_ns: 40000, pulses_per_rev: 2 };
let state = { fan: { available: true, mode: 'auto', inventory: { instances: [instance] },
  items: [{ id: 'main', pct: 60, control_mode: 'auto' }] } };
let hardware = { board: { id: 'orangepi-zero3w', name: 'Orange Pi Zero 3W', state: 'acceptance_pending' },
  catalog: [{ id: 'elec-rpi-robot-hat-d1', brand: 'elec_RPI_Robot_HAT', model: 'D1', connectors: { J7: { usage: ['fan-pwm-with-optional-tach'] } } }],
  topology: { schema: 'zelux.hardware-topology/v1', hats: [], bindings: [] }, resolved: [] };
let request, applyHook = null;
const ctx = { link: { online: true }, state: () => state,
  store: { subscribe(fn) { notify = fn; return () => { notify = null; }; },
    set(key, value) { assert.equal(key, 'st'); state = value; notify?.(); } },
  cmd: async (name, args) => {
    calls.push([name, structuredClone(args)]);
    if (name === 'fan.op') return { fan: structuredClone(state.fan) };
    if (args.op === 'preview') {
      request = structuredClone(args.request);
      return { token: 'topology-token', plan: { topology: request.topology } };
    }
    if (args.op === 'pwm_preview') return { preview: { token: 'overlay-token', diff: 'PE3 overlay' } };
    return { hardware: structuredClone(hardware) };
  },
  run: async (name, args) => {
    calls.push([name, structuredClone(args)]);
    if (name === 'hardware.op') {
      if (args.op === 'apply') {
        if (applyHook) await applyHook();
        hardware.topology = structuredClone(request.topology);
        if (request.fan) {
          const created = { ...request.fan, id: request.topology.bindings[0].device_id,
            driver_id: 'zelux.fan.radxa-pwm', enabled: false, pwm: { chip: 7, channel: 0 },
            pwm_pin: 'orangepi-zero3w-pin21-pwm0-pe3', tach_gpio: null };
          state.fan.inventory.instances.push(created);
        }
      }
      return { ok: true };
    }
    const instances = state.fan.inventory.instances;
    const current = instances.find(i => i.id === args.instance_id);
    if (args.op === 'instance_update') Object.assign(current, structuredClone(args.instance));
    if (args.op === 'instance_enable') current.enabled = true;
    if (args.op === 'instance_disable') current.enabled = false;
    return { fan: structuredClone(state.fan), result: { released: [] } };
  } };
const flush = () => new Promise(resolve => setImmediate(resolve));
let root = fanPage.page(ctx);
fanPage.mount(ctx);
await flush();
const button = text => all(root).find(n => n.tagName === 'button' && n.textContent === text);
const input = label => all(root).find(n => n.attributes['aria-label'] === label);
assert.equal(input('HAT 型号'), undefined, 'fan page must not manage HAT models');
assert.equal(input('待配置 PWM 物理引脚'), undefined);
assert.equal(input('PWM 物理引脚'), undefined);
assert.equal(button('添加风扇实例'), undefined, 'raw pin based creation must be replaced');
assert.equal(button('预览并绑定所选接口').disabled, true, 'missing HAT must block binding');
assert.ok(root.textContent.includes('请先到 HAT 扩展板页面挂载扩展板'));
const firstRange = root.querySelectorAll('input').find(n => n.attributes.type === 'range');
const nameInput = root.querySelectorAll('input').find(n => n.attributes.type === 'text' && !n.disabled);
nameInput.value = 'unsaved local edit';
await button('禁用实例').events.click();
assert.equal(calls.at(-1)[1].op, 'instance_disable');
assert.equal(firstRange.disabled, true);
assert.equal(root.querySelectorAll('input').find(n => n.attributes.type === 'range'), firstRange);
assert.equal(nameInput.value, 'unsaved local edit', 'telemetry must preserve in-progress edits');
await button('保存实例').events.click();
assert.equal(calls.at(-1)[1].instance.enabled, false, 'save must preserve current torque-independent fan enable state');
assert.deepEqual(calls.at(-1)[1].instance.pwm, instance.pwm, 'legacy mapping must be preserved without editable GPIO fields');
assert.equal(calls.at(-1)[1].instance.tach_gpio, 150);
const direction = input('PWM 调速方向');
direction.value = 'true';
notify();
assert.equal(direction.value, 'true');
await button('保存实例').events.click();
assert.equal(calls.at(-1)[1].instance.active_low, true);
await button('启用实例').events.click();
assert.equal(calls.at(-1)[1].op, 'instance_enable');
ctx.link.online = false;
notify();
assert.equal(button('禁用实例').disabled, true);
ctx.link.online = true;

// HAT is managed elsewhere; only its connector is selected here.
hardware.topology.hats = [{ id: 'hat-1', profile_id: 'elec-rpi-robot-hat-d1', upstream: { board_header: 'main-40pin', wiring: 'standard' } }];
await button('刷新硬件状态').events.click();
assert.equal(button('预览并绑定所选接口').disabled, false);
assert.equal(input('HAT 接口').value, 'J7');
input('新风扇 ID').value = 'j7-fan';
input('新风扇名称').value = 'J7 cooler';
input('PWM 极性').value = 'true';
input('已核实接口电气连接').checked = true;
await button('预览所选接口设备树').events.click();
assert.ok(calls.some(([name, args]) => name === 'hardware.op' && args.op === 'pwm_apply' && args.token === 'overlay-token'));
let release;
applyHook = () => new Promise(resolve => { release = resolve; });
const pending = button('预览并绑定所选接口').events.click();
await flush();
await button('预览并绑定所选接口').events.click();
assert.equal(calls.filter(([name, args]) => name === 'hardware.op' && args.op === 'apply').length, 1, 'busy binding cannot submit duplicate writes');
release();
await pending;
applyHook = null;
assert.ok(state.fan.inventory.instances.some(i => i.id === 'j7-fan' && i.enabled === false));
assert.ok(root.textContent.includes('J7 cooler'), 'created instance must appear without waiting for telemetry');
assert.ok(!('pwm' in request.fan), 'browser must not choose Linux PWM resource IDs');
assert.equal(request.topology.bindings[0].connector, 'J7');
const boundRow = all(root).filter(n => n.tagName === 'section' && n.textContent.includes('HAT 接口已绑定')).at(-1);
const boundInputs = all(boundRow).filter(n => ['input', 'select'].includes(n.tagName));
assert.equal(boundInputs.find(n => n.attributes['aria-label'] === 'PWM 调速方向').disabled, true);
const boundName = boundInputs.find(n => n.attributes.type === 'text' && !n.disabled);
boundName.value = 'Renamed cooler';
await all(boundRow).find(n => n.tagName === 'button' && n.textContent === '保存实例').events.click();
assert.equal(calls.at(-1)[1].instance.active_low, true);
assert.deepEqual(calls.at(-1)[1].instance.pwm, { chip: 7, channel: 0 });
assert.equal(all(boundRow).find(n => n.tagName === 'button' && n.textContent === '删除实例').disabled, true);
hardware.pending_operation = true;
await button('刷新硬件状态').events.click();
assert.equal(button('预览并绑定所选接口').disabled, true);
hardware.pending_operation = false;
hardware.board = { state: 'unknown_board', name: 'Unknown' };
await button('刷新硬件状态').events.click();
assert.equal(button('预览并绑定所选接口').disabled, true);
assert.ok(!all(root).some(n => n.tagName === 'option' && /radxa-|orangepi-/.test(n.value)), 'no stale Board-pin selector may survive');
fanPage.unmount();

// Late status replies cannot populate a replacement page.
const originalCmd = ctx.cmd;
let resolveOld;
ctx.cmd = () => new Promise(resolve => { resolveOld = resolve; });
root = fanPage.page(ctx); fanPage.mount(ctx);
fanPage.unmount();
ctx.cmd = originalCmd;
state = { marker: 'replacement', fan: { available: true, inventory: { instances: [] }, items: [] } };
root = fanPage.page(ctx); fanPage.mount(ctx);
resolveOld({ hardware: { ...hardware, topology: { ...hardware.topology, hats: [] } } });
await flush();
assert.equal(state.marker, 'replacement');
assert.equal(state.fan.inventory.instances.length, 0);
fanPage.unmount();
console.log('PASS: fan connector workflow, old pin controls removed, legacy preservation, disabled creation, busy/identity gating, bound parameter protection, late reply isolation');
