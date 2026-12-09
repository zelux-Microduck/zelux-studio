import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ROUTES, MORE_PATHS } from '../js/router.js';
class Element {
  constructor(tag = '') { this.tagName = tag; this.children = []; this.events = {}; this.style = {}; this.dataset = {}; this.attributes = {}; this.value = ''; this.disabled = false; }
  append(...nodes) { for (const node of nodes) { node.parentNode = this; this.children.push(node); } }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  addEventListener(name, fn) { this.events[name] = fn; }
  reportValidity() { return true; }
  setAttribute(key, val) { this.attributes[key] = val; }
  set textContent(val) { this.text = String(val); this.children = []; }
  get textContent() { return (this.text || '') + this.children.map(n => n.textContent).join(''); }
}
const all = node => [node, ...node.children.flatMap(all)];
globalThis.Node = Element;
globalThis.document = { createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag),
  createTextNode: text => { const node = new Element('#text'); node.textContent = text; return node; }, getElementById: () => null };
let confirmation = '';
globalThis.window = { confirm: message => { confirmation = message; return true; } };
const { createHardwarePanel } = await import('../js/hardware-panel.js');
const calls = [];
const orangeHeaders = { 'main-40pin': { 7: { pwm_pin_id: 'pin7' }, 21: { pwm_pin_id: 'pin21' } } };
let state = { board: { id: 'orangepi-zero3w', name: 'Orange Pi Zero 3W', state: 'acceptance_pending', status: 'manual', profile: { headers: orangeHeaders } },
  catalog: [{ id: 'elec-rpi-robot-hat-d1', brand: 'elec_RPI_Robot_HAT', model: 'D1' }],
  topology: { schema: 'zelux.hardware-topology/v1', hats: [], bindings: [] }, resolved: [] };
let request;
// Protocol fixture: keep Studio tests independent of sibling checkout locations.
const d1 = { ...state.catalog[0], speaker: { codec: 'tlv320aic3104' }, connectors: Object.fromEntries([
  ['J5', 'i2c', 'sda', 3, 'scl', 5], ['J6', 'gpio-pair', 'io1', 7, 'io2', 29],
  ['J7', 'fan-pwm-with-optional-tach', 'tach', 24, 'pwm', 21], ['J8', 'gpio-pair', 'io1', 19, 'io2', 23]
].map(([key, usage, first, pin3, second, pin4]) => [key, { usage: [usage], electrical: '3.3V；须核验实物接线',
  signals: { ground: { connector_pin: 1 }, supply: { connector_pin: 2, volts: 3.3 },
    [first]: { connector_pin: 3, header_pin: pin3 }, [second]: { connector_pin: 4, header_pin: pin4 } } }])) };
d1.connectors.J6.usage.push('fan-pwm-with-optional-tach');
d1.connectors.J6.fan_signals = { pwm: 'io1', tach: 'io2' };
const orangeFanHints = {
  J6: '从 J7 换到 J6 时对调线束第 3、4 脚。J6.3 接 PWM，J6.4 接 FG。',
  J7: 'J7.3 的 FG 与摄像头主时钟 MCLK0 共用 PE0，使用摄像头时会发生测速冲突。'
};
d1.fan_ports_by_board = { 'orangepi-zero3w': orangeFanHints };
state.catalog = [d1];
const ctx = { link: { online: true }, cmd: async (name, args) => {
  calls.push([name, args]);
  if (name === 'fan.op') return { fan: { inventory: { instances: [] } } };
  if (args.op === 'preview') { request = args.request; return { token: 'topology-token', plan: { topology: request.topology } }; }
  if (args.op === 'pwm_preview') return { preview: { token: 'overlay-token', diff: 'PE3 overlay' } };
  return { hardware: structuredClone(state) };
}, run: async (name, args) => {
  calls.push([name, args]);
  if (args.op === 'apply') state.topology = structuredClone(request.topology);
  return { ok: true };
} };
let panel = createHardwarePanel(ctx);
const button = text => all(panel.el).find(n => n.tagName === 'button' && n.textContent === text);
const input = label => all(panel.el).find(n => n.attributes['aria-label'] === label);
const portChoices = () => input('HAT 接口').children.map(node => node.value);
const visibleFanHint = () => {
  const hint = input('风扇接口提示');
  return hint && !hint.hidden ? hint.textContent : '';
};
await panel.refresh();
assert.ok(panel.el.textContent.includes('Orange Pi Zero 3W'));
assert.ok(all(panel.el).filter(n => n.tagName === 'select').every(n => !/主控|Board/.test(n.attributes['aria-label'] || '')));
assert.equal(input('HAT 型号').children[0].textContent, 'D1');
await button('预览并添加 HAT').events.click();
assert.equal(state.topology.hats[0].profile_id, 'elec-rpi-robot-hat-d1');
assert.match(confirmation, /准备扬声器驱动/);
assert.ok(!('board_id' in request.topology));
assert.ok(!all(panel.el).some(n => n.attributes['aria-label'] === 'HAT 接口'), 'HAT page must not duplicate fan binding controls');
for (const key of ['J5', 'J6', 'J7', 'J8']) assert.ok(panel.el.textContent.includes(key), `HAT page must describe ${key}`);
assert.ok(!calls.some(([name]) => name === 'fan.op'), 'HAT management page must not fetch the fan inventory');
assert.ok(calls.some(([, args]) => args.op === 'catalog'));
assert.ok(!calls.some(([, args]) => args.op === 'status'), 'catalog browsing must not trigger runtime PWM probing');
panel.dispose();
panel = createHardwarePanel(ctx, { section: 'fan' });
await panel.refresh();
assert.equal(input('HAT 品牌'), undefined, 'fan page must not duplicate HAT model management');
assert.deepEqual(portChoices(), ['J6', 'J7']);
assert.equal(input('HAT 接口').value, 'J7', 'keep the original dedicated fan port selected by default');
assert.ok(visibleFanHint().includes(orangeFanHints.J7));
assert.ok(!visibleFanHint().includes(orangeFanHints.J6));
const beforeSelection = calls.length;
input('HAT 接口').value = 'J6';
input('HAT 接口').events.change();
assert.ok(visibleFanHint().includes(orangeFanHints.J6));
assert.ok(!visibleFanHint().includes(orangeFanHints.J7));
assert.equal(calls.length, beforeSelection, 'changing the selected port only updates the form');
assert.equal(button('预览并绑定所选接口').disabled, false);
assert.match(input('接口能力与接线').textContent, /J6\.3 io1 \(PWM\).*J6\.4 io2 \(FG\)/);
await button('预览所选接口设备树').events.click();
assert.equal(calls.findLast(([, args]) => args.op === 'pwm_preview')[1].topology.bindings[0].connector, 'J6');
const orangeBoard = structuredClone(state.board);
state.board.profile.headers = { 'main-40pin': { 21: { pwm_pin_id: 'pin21' } } };
await panel.refresh();
assert.deepEqual(portChoices(), ['J7'], 'the allowed port must also have a board mapping');
assert.equal(input('HAT 接口').value, 'J7');
assert.ok(visibleFanHint().includes(orangeFanHints.J7));
state.board = { id: 'radxa-zero3w', state: 'recognized', profile: { headers: state.board.profile.headers } };
await panel.refresh();
assert.deepEqual(portChoices(), ['J5', 'J6', 'J7', 'J8']);
assert.equal(visibleFanHint(), '', 'another board must not inherit Orange Pi wiring advice');
input('HAT 接口').value = 'J6';
input('HAT 接口').events.change();
assert.equal(button('预览并绑定所选接口').disabled, true, 'physical HAT wiring alone cannot enable J6 on an unmapped host');
assert.ok(!input('HAT 接口').children.find(node => node.value === 'J6').textContent.includes('fan-pwm'));
for (const key of ['J5', 'J8']) {
  input('HAT 接口').value = key;
  input('HAT 接口').events.change();
  assert.equal(button('预览并绑定所选接口').disabled, true, `${key} must not be treated as a PWM fan port`);
  assert.ok(input('接口能力与接线').textContent.includes(`${key}.3`));
  const count = calls.length;
  await button('预览并绑定所选接口').events.click();
  await button('仅保存草稿（不生效）').events.click();
  assert.equal(calls.length, count, 'unsupported ports must not send binding or draft writes');
}
state.board = orangeBoard;
await panel.refresh();
assert.deepEqual(portChoices(), ['J6', 'J7']);
assert.equal(input('HAT 接口').value, 'J7', 'a stale selection from a different board must be discarded');
input('HAT 接口').value = 'J7';
input('HAT 接口').events.change();
const before = calls.length;
await button('预览并绑定所选接口').events.click();
assert.equal(calls.length, before, 'new fan must not guess PWM polarity');
input('PWM 极性').value = 'true';
input('已核实接口电气连接').checked = true;
await button('预览并绑定所选接口').events.click();
assert.equal(request.fan.active_low, true);
assert.equal(request.topology.bindings[0].connector, 'J7');
assert.ok(!('pwm' in request.fan), 'browser must not supply Linux resource numbers for HAT binding');
await button('预览所选接口设备树').events.click();
assert.ok(calls.some(([, args]) => args.op === 'pwm_apply' && args.token === 'overlay-token' && args.confirm));
state.topology.bindings[0].connector = 'J6';
panel.dispose();
panel = createHardwarePanel(ctx, { section: 'fan' });
await panel.refresh();
assert.equal(input('HAT 接口').value, 'J6', 'reopening the fan page uses the actual binding');
assert.ok(visibleFanHint().includes(orangeFanHints.J6));
state.board = { state: 'unknown_board', name: '未知主控' };
await panel.refresh();
assert.equal(button('预览并绑定所选接口').disabled, true);
assert.equal(button('预览并添加 HAT'), undefined);
panel.dispose();
// Alternate catalog, two independent fan connectors, and no D1-specific pin names.
const saved = structuredClone(state);
const other = { id: 'fixture-board', brand: 'Fixture', model: 'Cooling Duo',
  upstream: { header: 'main-40pin', reference: 'HOST' },
  connectors: { M1: d1.connectors.J7, M2: d1.connectors.J7 } };
state = { ...saved, board: orangeBoard, catalog: [d1, other],
  topology: { ...saved.topology, hats: [], bindings: [] } };
panel = createHardwarePanel(ctx);
await panel.refresh();
input('HAT 品牌').value = other.brand;
input('HAT 品牌').events.change();
assert.equal(input('HAT 型号').value, other.id);
await button('预览并添加 HAT').events.click();
assert.equal(request.topology.hats[0].profile_id, other.id);
panel.dispose();
const first = { device_id: 'keep-me', hat_id: state.topology.hats[0].id, connector: 'M1',
  usage: 'fan-pwm-with-optional-tach', tach: false };
state.topology.bindings = [first];
panel = createHardwarePanel(ctx, { section: 'fan' });
await panel.refresh();
assert.deepEqual(portChoices(), ['M1', 'M2'], 'another HAT on the same board keeps its own connectors');
assert.equal(visibleFanHint(), '');
input('HAT 接口').value = 'M2';
input('HAT 接口').events.change();
input('新风扇 ID').value = 'second';
input('PWM 极性').value = 'true';
input('已核实接口电气连接').checked = true;
await button('预览并绑定所选接口').events.click();
assert.deepEqual(request.topology.bindings[0], first);
assert.equal(request.topology.bindings[1].connector, 'M2');
await button('预览所选接口设备树').events.click();
assert.ok(calls.some(([, args]) => args.op === 'pwm_preview' && args.device_id === 'second'));
await button('预览并解绑所选接口').events.click();
assert.deepEqual(request.topology.bindings, [first]);
state.catalog = [{ ...other, connectors: undefined }];
await panel.refresh();
assert.equal(input('HAT 接口').children.length, 0, 'a missing connector catalog must not invent a port');
assert.equal(button('预览并绑定所选接口').disabled, true);
state.topology.hats = [];
state.topology.bindings = [];
state.catalog = [d1];
await panel.refresh();
assert.equal(visibleFanHint(), '', 'a catalog entry alone must not show mounted HAT advice');
panel.dispose();
state = saved;
const route = ROUTES.find(route => route.path === '/hardware');
assert.equal(route.title, 'HAT 扩展板');
assert.equal(route.file, 'hardware');
assert.ok(!route.hidden, 'HAT page must appear in sidebar navigation');
assert.ok(MORE_PATHS.includes(route.path), 'HAT page must remain accessible on mobile');
const fanSource = await readFile(new URL('../js/pages/fan.js', import.meta.url), 'utf8');
assert.ok(fanSource.includes("section: 'fan'"), 'fan page must host the connector configuration');
assert.ok(!/PWM 物理引脚|待配置 PWM|测速 GPIO（可选）|pwm_setup_preview|instance_create/.test(fanSource), 'old direct-pin and raw GPIO configuration must be removed');
const hardwarePage = await import('../js/pages/hardware.js');
let speaker = { available: true, volume: 50, muted: false, can_test: true };
const page = hardwarePage.page({ ...ctx, cmd: async (name, args) => {
  if (!args.op.startsWith('speaker_')) return ctx.cmd(name, args);
  calls.push([name, args]);
  if (args.op === 'speaker_volume') speaker = { ...speaker, volume: args.volume };
  if (args.op === 'speaker_mute') speaker = { ...speaker, muted: args.muted, can_test: !args.muted };
  if (args.op === 'speaker_retry') speaker = { available: false, deployment: 'queued', reason: '等待系统准备' };
  return { speaker: { ...speaker, ...(args.op === 'speaker_test' ? { test_played: true } : {}) } };
} });
assert.ok(page.textContent.includes('HAT 扩展板'));
assert.ok(all(page).some(node => node.attributes['aria-label'] === 'HAT 型号'));
assert.ok(!all(page).some(node => node.attributes['aria-label'] === 'HAT 接口'));
const audioButton = label => all(page).find(node => node.tagName === 'button' && node.textContent === label);
const volume = all(page).find(node => node.attributes['aria-label'] === '扬声器音量百分比');
assert.equal(audioButton('播放测试音').disabled, true);
await audioButton('刷新状态').events.click();
assert.equal(volume.value, 50);
assert.ok(page.textContent.includes('扬声器通路已开启'));
volume.value = '35';
await audioButton('设置音量').events.click();
assert.deepEqual(calls.at(-1), ['hardware.op', { op: 'speaker_volume', volume: 35 }]);
await audioButton('静音').events.click();
assert.equal(audioButton('播放测试音').disabled, true);
await audioButton('取消静音').events.click();
await audioButton('播放测试音').events.click();
assert.ok(page.textContent.includes('请确认实体扬声器是否出声'));
speaker = { available: true, volume: 0, muted: false, can_test: false, reason: '输出增益为零' };
await audioButton('刷新状态').events.click();
assert.ok(page.textContent.includes('输出增益为零'));
assert.equal(audioButton('播放测试音').disabled, true);
speaker = { available: true, volume: 35, muted: false, line_balanced: false, can_test: false };
await audioButton('刷新状态').events.click();
assert.ok(page.textContent.includes('左右声道静音状态不同'));
speaker = { available: false, deployment: 'error', reason: '缺少匹配的内核头文件' };
await audioButton('刷新状态').events.click();
assert.ok(page.textContent.includes('缺少匹配的内核头文件'));
assert.equal(audioButton('播放测试音').disabled, true);
assert.equal(audioButton('重试扬声器部署').hidden, false);
const realTimeout = globalThis.setTimeout, realClear = globalThis.clearTimeout;
let poll = null;
globalThis.setTimeout = fn => { poll = fn; return 42; };
globalThis.clearTimeout = () => { poll = null; };
await audioButton('重试扬声器部署').events.click();
assert.deepEqual(calls.at(-1), ['hardware.op', { op: 'speaker_retry' }]);
assert.equal(audioButton('重试扬声器部署').hidden, true);
speaker = { available: false, deployment: 'reboot_required', reason: '扬声器驱动已准备好。请重启主控。' };
await poll();
assert.ok(page.textContent.includes('请重启主控'));
assert.equal(poll, null);
speaker = { available: false, deployment: 'preparing', reason: '正在准备驱动' };
await audioButton('刷新状态').events.click();
assert.ok(poll);
hardwarePage.unmount();
assert.equal(poll, null);
globalThis.setTimeout = realTimeout;
globalThis.clearTimeout = realClear;
console.log('PASS: detected Board read-only, D1 J5/J6/J7/J8 catalog, non-PWM write/draft rejection, explicit polarity, overlay token envelope, unknown-board gating');
