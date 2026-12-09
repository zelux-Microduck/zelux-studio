/* 手柄页：实体手柄状态 + 网页虚拟手柄（Pointer Events）+ 按键绑定。
   虚拟手柄和实体手柄共用 pad.op，谁在动听谁的；虚拟输入只在最近 5 s 内算"在用"。 */

import {
  h, icon, btn, card, chip, fmt, get, DASH, selectEl, toast,
} from '../ui.js';
import { bindPadButtons } from '../pad-buttons.js';

const STICK_MS = 100;
const DEADZONE = 0.08;
const EXPO = 1.6;

const ACTIONS = [
  { value: 'none', label: '（不绑）' },
  { value: 'sitstand', label: '坐下/站起 sitstand' },
  { value: 'ground_pick', label: '地上捡东西' },
  { value: 'kick_left', label: '左脚踢' },
  { value: 'kick_right', label: '右脚踢' },
  { value: 'roulade', label: '前滚翻' },
  { value: 'sit_toggle', label: '坐下/站起（切换）' },
  { value: 'estop', label: '急停（卸力）' },
  { value: 'servo_restart', label: '重启舵机' },
  { value: 'gait_toggle', label: '切换步态' },
];

const BIND_KEYS = [
  ['a', '×'], ['b', '○'], ['x', '□'], ['y', '△'],
  ['lb', 'L1'], ['rb', 'R1'], ['l3', 'L3'], ['r3', 'R3'],
  ['dpad_up', '十字上'], ['dpad_down', '十字下'], ['dpad_left', '十字左'], ['dpad_right', '十字右'],
  ['select', 'Create'], ['start', 'Start（仅实体手柄绑定）'],
];

let unsub = null;
let unsubLink = null;
let ctxRef = null;
let el = {};
let seq = 0;
let timer = 0;
let leaseGeneration = null;
let drivePending = false;
let initPending = false;
let lifecycleEpoch = 0;
let keyControls = null;
const activeSticks = new Set();
const axes = { lx: 0, ly: 0, rx: 0, ry: 0 };

export function page(ctx) {
  keyControls?.dispose();
  lifecycleEpoch += 1;
  ctxRef = ctx;
  seq = 0;
  leaseGeneration = null;
  drivePending = false;
  initPending = false;
  axisBox.map = {};
  activeSticks.clear();
  axes.lx = 0; axes.ly = 0; axes.rx = 0; axes.ry = 0;

  /* ---------------- 状态卡 ---------------- */
  const connChip = h('div.row', {});
  const nameText = h('span.kv-v', {}, DASH);
  const battText = h('span.kv-v', {}, DASH);
  const sourceText = h('span.kv-v', {}, DASH);
  const hintText = h('div.hint-line', {});
  const inputText = h('div.hint-line.mono', {});
  const candBox = h('div.stack-8', {});

  const scanBtn = btn('重新扫描', { icon: 'refresh', onClick: () => scan() });
  const pairBtn = btn('配对向导', { kind: 'outline', onClick: () => pairWizard() });

  const statusCard = card({ title: '手柄', sub: '实体优先，虚拟手柄随时可用' },
    connChip,
    h('div', { style: { marginTop: '8px' } },
      h('div.kv', {}, h('span.kv-k', '名称'), nameText),
      h('div.kv', {}, h('span.kv-k', '连接方式'), sourceText),
      h('div.kv', {}, h('span.kv-k', '电量'), battText),
      h('div.kv', {}, h('span.kv-k', '接收序号'), h('span.kv-v.mono', { id: 'pad-seq' }, DASH))),
    h('div.row', { style: { marginTop: '10px' } }, scanBtn, pairBtn),
    hintText, inputText, candBox);

  /* ---------------- SVG 手柄 ---------------- */
  const NS = 'http://www.w3.org/2000/svg';
  const mk = (tag, attrs = {}) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    return n;
  };

  const knobL = mk('circle', { class: 'stick-knob', cx: 165, cy: 164, r: 16, 'data-stick': 'l' });
  const knobR = mk('circle', { class: 'stick-knob', cx: 395, cy: 164, r: 16, 'data-stick': 'r' });

  const gamepad = mk('svg', {
    class: 'pad-svg', viewBox: '0 -24 560 354', role: 'group',
    'aria-label': '网页虚拟手柄：左右摇杆可拖，按键可点',
  });
  const add = (node) => { gamepad.append(node); return node; };

  // DualSense 风格壳体：宽肩、收腰握柄、顶部触控板；只绘制控制器造型，不复制 Sony 标识。
  add(mk('path', { class: 'body', d: 'M88 57 C111 33 148 31 179 39 L210 48 C253 60 307 60 350 48 L381 39 C412 31 449 33 472 57 C494 81 507 126 512 181 C516 224 497 250 469 245 C443 241 422 216 400 194 L374 171 C347 154 316 147 280 147 C244 147 213 154 186 171 L160 194 C138 216 117 241 91 245 C63 250 44 224 48 181 C53 126 66 81 88 57 Z' }));
  add(mk('path', { class: 'grip', d: 'M102 197 C105 237 123 284 148 310 C164 326 188 324 198 302 L216 251 L194 219 L156 199 Z' }));
  add(mk('path', { class: 'grip', d: 'M458 197 C455 237 437 284 412 310 C396 326 372 324 362 302 L344 251 L366 219 L404 199 Z' }));
  add(mk('path', { class: 'touchpad', d: 'M221 71 Q280 57 339 71 L331 112 Q280 122 229 112 Z' }));
  add(mk('path', { class: 'touchpad-seam', d: 'M280 66 L280 115' }));
  // L1 / R1 与扳机 L2 / R2
  add(mk('rect', { class: 'shoulder-key', x: 102, y: 26, width: 132, height: 22, rx: 11, 'data-key': 'lb' }));
  add(mk('rect', { class: 'shoulder-key', x: 326, y: 26, width: 132, height: 22, rx: 11, 'data-key': 'rb' }));
  add(mk('text', { class: 'shoulder-label', x: 168, y: 41, 'text-anchor': 'middle' })).textContent = 'L1';
  add(mk('text', { class: 'shoulder-label', x: 392, y: 41, 'text-anchor': 'middle' })).textContent = 'R1';
  for (const [key, label, x] of [['lt', 'L2', 117], ['rt', 'R2', 339]]) {
    add(mk('rect', { class: 'trigger-key', x, y: -20, width: 104, height: 42, rx: 10,
      'data-key': key, 'aria-label': `${label} 扳机，按住张嘴` }));
    add(mk('text', { class: 'shoulder-label', x: x + 52, y: 5, 'text-anchor': 'middle' })).textContent = label;
  }

  // 不对称摇杆布置更接近 DualSense
  const wellL = add(mk('circle', { class: 'stick-well', cx: 182, cy: 176, r: 35 }));
  const wellR = add(mk('circle', { class: 'stick-well', cx: 310, cy: 238, r: 35 }));
  add(mk('circle', { class: 'stick-ring', cx: 182, cy: 176, r: 27 }));
  add(mk('circle', { class: 'stick-ring', cx: 310, cy: 238, r: 27 }));
  add(mk('line', { class: 'axis-mark', x1: 147, y1: 176, x2: 217, y2: 176 }));
  add(mk('line', { class: 'axis-mark', x1: 182, y1: 141, x2: 182, y2: 211 }));
  add(mk('line', { class: 'axis-mark', x1: 275, y1: 238, x2: 345, y2: 238 }));
  add(mk('line', { class: 'axis-mark', x1: 310, y1: 203, x2: 310, y2: 273 }));
  knobL.setAttribute('cx', '182'); knobL.setAttribute('cy', '176');
  knobR.setAttribute('cx', '310'); knobR.setAttribute('cy', '238');
  add(knobL); add(knobR);
  add(mk('circle', { class: 'stick-click', cx: 182, cy: 176, r: 9, 'data-key': 'l3' }));
  add(mk('circle', { class: 'stick-click', cx: 310, cy: 238, r: 9, 'data-key': 'r3' }));
  add(mk('text', { class: 'label', x: 182, y: 222, 'text-anchor': 'middle' })).textContent = 'L3';
  add(mk('text', { class: 'label', x: 310, y: 292, 'text-anchor': 'middle' })).textContent = 'R3';

  // D-pad 方向和图形符号
  const dpad = (cx, cy) => {
    const arms = [
      ['dpad_up', cx, cy - 20, 24, 28, '▲'], ['dpad_down', cx, cy + 20, 24, 28, '▼'],
      ['dpad_left', cx - 20, cy, 28, 24, '◀'], ['dpad_right', cx + 20, cy, 28, 24, '▶'],
    ];
    for (const [key, x, y, w, hgt, glyph] of arms) {
      add(mk('rect', { class: 'dpad btnface', x: x - w / 2, y: y - hgt / 2, width: w, height: hgt, rx: 6, 'data-key': key }));
      add(mk('text', { class: 'dpad-glyph', x, y: y + 4, 'text-anchor': 'middle' })).textContent = glyph;
    }
    add(mk('rect', { class: 'dpad-center', x: cx - 12, y: cy - 12, width: 24, height: 24, rx: 4 }));
  };
  dpad(112, 151);

  // PS 布局的 △ ○ × □（只作为网页控制器符号）
  const faceBtn = (cx, cy, label, key, color) => {
    add(mk('circle', { class: 'face-button', cx, cy, r: 16, 'data-key': key, style: `--face-color:${color}` }));
    add(mk('text', { class: 'face-glyph', x: cx, y: cy + 5, 'text-anchor': 'middle', style: `--face-color:${color}` })).textContent = label;
  };
  faceBtn(426, 111, '△', 'y', '#148A56');
  faceBtn(454, 151, '○', 'b', '#E54B69');
  faceBtn(426, 191, '×', 'a', '#3988E8');
  faceBtn(398, 151, '□', 'x', '#C65BE5');

  // 中央控制键、Create / Options
  add(mk('circle', { class: 'home-key', cx: 280, cy: 144, r: 10, 'data-key': 'guide' }));
  add(mk('path', { class: 'home-mark', d: 'M274 144 Q280 136 286 144 Q280 152 274 144 Z' }));
  add(mk('rect', { class: 'center-key', x: 236, y: 127, width: 30, height: 15, rx: 7, 'data-key': 'select' }));
  add(mk('rect', { class: 'center-key', x: 294, y: 127, width: 30, height: 15, rx: 7, 'data-key': 'start' }));
  add(mk('text', { class: 'tiny-label', x: 251, y: 138, 'text-anchor': 'middle' })).textContent = 'CREATE';
  add(mk('text', { class: 'tiny-label', x: 309, y: 138, 'text-anchor': 'middle' })).textContent = 'START';
  add(mk('text', { class: 'touch-label', x: 280, y: 93, 'text-anchor': 'middle' })).textContent = 'DUALSENSE STYLE';

  const padCard = card({ title: '网页虚拟手柄', sub: '拖摇杆 = 推摇杆；松手立刻停车' },
    gamepad,
    h('div.stick-read', {},
      axisBox('lx', '左右'), axisBox('ly', '前后'), axisBox('rx', '转向'), axisBox('ry', '备用')),
    h('div.row', { style: { marginTop: '10px', flexWrap: 'wrap' } },
      h('span.hint-line.grow', {}, '先按 Start 或「站起来」初始化，站稳后点「开始走」。×（A）默认触发「地上捡东西」。按住 L2 或 R2 张嘴，两个扳机都松开时合嘴。松开摇杆将速度归零。点「停止行走」退出步态，HD1910 在机身直立、关节稳定时缓慢回到 HOME；反馈异常会中止回位。离开页面会释放遥控。'),
      btn('站起来', { size: 'sm', onClick: () => tapKey('start') }),
      btn('开始走', { size: 'sm', kind: 'primary', onClick: () => walk(true) }),
      btn('停止行走', { size: 'sm', kind: 'warn', onClick: () => walk(false) })));

  el = {
    connChip, nameText, battText, sourceText, hintText, inputText, candBox, scanBtn, pairBtn,
    gamepad, knobL, knobR, seqNode: null, axis: {},
  };

  bindStick(gamepad, knobL, 'l');
  bindStick(gamepad, knobR, 'r');
  keyControls = bindGamepadKeys(gamepad, ctx);

  const bindCard = card({ title: '按键绑定', sub: '动作需已加载模型并处于开始走状态；长按前滚翻可连续，松开停止续发，由主程序完成动作收尾。缺失模型会明确拒绝。' }, h('div.bind-list'));

  const pageEl = h('div.page', {},
    h('div.page-head', {},
      h('div', {},
        h('h1.page-title', '手柄'),
        h('div.page-desc', 'Start / 站起来初始化；开始走启用策略，停下关闭策略。网页控制权自动管理，离开页面只停车并释放控制权。顶栏卸力仍是急停。')),
      h('div.page-head-actions', {},
        btn('去总控', { onClick: () => ctx.go('/') }))),
    h('div.pad-layout', {},
      h('div.stack', {}, padCard),
      h('div.pad-side', {}, statusCard, bindCard)));

  el.bindList = bindCard.body.querySelector('.bind-list');
  el.seqNode = statusCard.querySelector('#pad-seq');
  return pageEl;
}

function axisBox(key, label) {
  const v = h('div.v', {}, '0.00');
  const box = h('div', {}, h('div.k', `${key} · ${label}`), v);
  if (!axisBox.map) axisBox.map = {};
  axisBox.map[key] = v;
  return box;
}

function bindGamepadKeys(gamepad, ctx) {
  const isTrigger = key => key === 'lt' || key === 'rt';
  return bindPadButtons(gamepad, (key, down) => {
    if (!ctx.link.online) return;
    if (isTrigger(key)) {
      if (timer && Number.isSafeInteger(leaseGeneration)) sendSticks();
      return;
    }
    if (key === 'start') return down ? tapKey(key, gamepad.querySelector('[data-key="start"]')) : undefined;
    return ctx.run('pad.op', { op: 'key', key, down, lease_generation: leaseGeneration });
  }, key => ctxRef === ctx && ctx.link.online && !document.hidden && document.hasFocus()
    && (!isTrigger(key) || (timer && Number.isSafeInteger(leaseGeneration)
      && !drivePending && ctx.state()?.pad?.armed === true)));
}

export function mount(ctx) {
  ctxRef = ctx;
  axes.lx = axes.ly = axes.rx = axes.ry = 0;
  unsub = ctx.store.subscribe(() => paint(ctx));
  buildBindings(ctx);
  paint(ctx);
  unsubLink = ctx.link.onStatus?.(() => {
    if (!ctx.link.online) suspendDriving();
  });
  window.addEventListener('blur', suspendDriving);
  document.addEventListener('visibilitychange', visibilityChanged);
}

export function unmount() {
  lifecycleEpoch += 1;
  window.removeEventListener('blur', suspendDriving);
  document.removeEventListener('visibilitychange', visibilityChanged);
  activeSticks.clear();
  axes.lx = axes.ly = axes.rx = axes.ry = 0;
  stopStream(true);
  keyControls?.dispose();
  keyControls = null;
  if (unsub) unsub();
  unsub = null;
  unsubLink?.();
  unsubLink = null;
  if (unsubBind) unsubBind();
  unsubBind = null;
  ctxRef = null;
  el = {};
  axisBox.map = {};
}

/* ---------------------------------------------------------------- 状态 */
function paint(ctx) {
  const st = ctx.state() || {};
  const pad = st.pad || {};
  const online = ctx.link.online;

  el.connChip.replaceChildren(
    chip(pad.connected ? '实体已连接' : pad.virtual ? '虚拟手柄在用' : '没有手柄', pad.connected ? 'ok' : pad.virtual ? 'info' : 'warn'),
    chip(pad.drive_owner === 'web' ? '网页已接管' : '网页未接管', pad.drive_owner === 'web' ? 'info' : 'warn'),
    st.robot?.telemetry?.fresh !== true ? chip('策略状态未知', 'warn')
      : st.robot?.state?.policy && st.robot.state.policy !== 'held' && st.robot.state.safety?.limp === false
        ? chip('策略运行中', 'ok') : chip('策略未运行'),
    pad.drive_state === 'enabling' ? chip('正在确认策略…', 'warn')
      : pad.drive_state === 'fault' ? chip('策略操作未确认', 'danger')
        : chip(pad.armed ? '摇杆输入已启用' : '摇杆输入未启用'),
    pad.mode ? chip(`模式 ${pad.mode}`) : null,
    pad.dropped ? chip(`丢弃 ${pad.dropped} 包`, 'warn') : null,
  );

  el.nameText.textContent = pad.name || (pad.virtual ? '网页虚拟手柄' : DASH);
  el.sourceText.textContent = pad.source === 'device' ? '实体（joydev/evdev）'
    : pad.source === 'virtual' ? '网页虚拟'
      : DASH;
  el.battText.textContent = pad.battery == null ? '—（joydev 不上报电量）' : fmt.pct(pad.battery);
  el.hintText.textContent = pad.note || pad.hint || (online ? '松手只停车；停止策略保留控制权；退出遥控只释放控制权，不关闭策略。' : '连接断了');

  el.scanBtn.disabled = !online;
  el.pairBtn.disabled = !online;

  const cands = pad.candidates || [];
  el.candBox.replaceChildren();
  if (cands.length) {
    el.candBox.append(h('div.subhead', { style: { marginTop: '8px' } }, `扫到 ${cands.length} 个设备`),
      ...cands.slice(0, 4).map((c) => h('div.row-between', { style: { padding: '3px 0' } },
        h('span.mono', { style: { fontSize: '11.5px' } }, c.name || c.path || '—'),
        btn('用它', { size: 'sm', onClick: () => pair(c.path || c.name) }))));
  }

  if (el.seqNode) el.seqNode.textContent = pad.seq === undefined ? DASH : String(pad.seq);

  // 摇杆读数：本地拖动优先（后端 10 Hz 回来会晚）
  const a = activeSticks.size ? axes : (pad.axes || {});
  for (const k of ['lx', 'ly', 'rx', 'ry']) {
    const node = axisBox.map && axisBox.map[k];
    if (!node) continue;
    const v = Number(a[k] ?? 0);
    node.textContent = (v >= 0 ? '+' : '') + v.toFixed(2);
    node.style.color = Math.abs(v) > DEADZONE ? 'var(--brand-ink)' : 'var(--ink-3)';
  }

  // 速度
  const sp = pad.speed || {};
  el.inputText.textContent = motionText(pad, st.robot);
  const spNode = el.gamepad?.parentElement?.querySelector('.stick-read');
  if (spNode) spNode.title = `vx ${fmt.f2(sp.vx)} m/s · wz ${fmt.f2(sp.wz)} rad/s`;
}

// Pure presentation: missing/stale telemetry is unknown, never a measured zero velocity.
export function motionText(pad = {}, robot = {}) {
  const vector = values => Array.isArray(values) && values.length === 3
    && values.every(v => typeof v === 'number' && Number.isFinite(v))
    ? values.map(v => v.toFixed(2)).join(' / ') : '未知';
  const speed = pad.speed || {};
  const move = robot?.telemetry?.fresh === true ? robot.state?.move : null;
  const limits = Array.isArray(move?.limited_by) ? move.limited_by.join('、') : '';
  return `Agent 转发目标：${vector([speed.vx, speed.vy, speed.wz])}`
    + ` · robotd 请求：${vector(move?.requested)} · 实际采用：${vector(move?.applied)}`
    + ` · 限制：${move ? (limits || '无已报告限制') : '反馈缺失或过期'}`
    + ` · 控制者：${pad.drive_owner || '未知/未接管'}（前两项 m/s，第三项 rad/s；均非实测速度）`;
}

/* ---------------------------------------------------------------- 摇杆 */
function bindStick(svg, knob, side) {
  const cx = side === 'l' ? 182 : 310;
  const cy = side === 'l' ? 176 : 238;
  const R = 35;

  const toLocal = (evt) => {
    const pt = svg.createSVGPoint();
    pt.x = evt.clientX;
    pt.y = evt.clientY;
    const m = svg.getScreenCTM();
    if (!m) return { x: cx, y: cy };
    const p = pt.matrixTransform(m.inverse());
    return p;
  };

  knob.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    knob.setPointerCapture(e.pointerId);
    knob.classList.add('is-live');
    activeSticks.add(side);
    const p = toLocal(e);
    updateStick(side, p.x, p.y, knob, cx, cy, R);
    startStream();
  });

  knob.addEventListener('pointermove', (e) => {
    if (!knob.hasPointerCapture || !knob.hasPointerCapture(e.pointerId)) return;
    const p = toLocal(e);
    updateStick(side, p.x, p.y, knob, cx, cy, R);
  });

  const end = (e) => {
    if (knob.hasPointerCapture && knob.hasPointerCapture(e.pointerId)) {
      knob.releasePointerCapture(e.pointerId);
    }
    knob.classList.remove('is-live');
    knob.setAttribute('cx', cx);
    knob.setAttribute('cy', cy);
    if (side === 'l') { axes.lx = 0; axes.ly = 0; } else { axes.rx = 0; axes.ry = 0; }
    activeSticks.delete(side);
    if (activeSticks.size === 0) stopStickInput();
    else sendSticks();
    paint(ctxRef);
  };
  knob.addEventListener('pointerup', end);
  knob.addEventListener('pointercancel', end);
  knob.addEventListener('lostpointercapture', () => {
    if (!knob.classList.contains('is-live')) return;
    knob.classList.remove('is-live');
    knob.setAttribute('cx', cx);
    knob.setAttribute('cy', cy);
    if (side === 'l') { axes.lx = 0; axes.ly = 0; } else { axes.rx = 0; axes.ry = 0; }
    activeSticks.delete(side);
    if (activeSticks.size === 0) stopStickInput();
    else sendSticks();
    paint(ctxRef);
  });
}

function updateStick(side, px, py, knob, cx, cy, R) {
  let dx = px - cx;
  let dy = py - cy;
  const len = Math.hypot(dx, dy);
  if (len > R) { dx = (dx / len) * R; dy = (dy / len) * R; }
  knob.setAttribute('cx', cx + dx);
  knob.setAttribute('cy', cy + dy);
  const nx = clamp1(dx / R);
  const ny = clamp1(dy / R);
  if (side === 'l') { axes.lx = nx; axes.ly = ny; } else { axes.rx = nx; axes.ry = ny; }
  paint(ctxRef);
}

function clamp1(v) {
  return Math.max(-1, Math.min(1, Number(v) || 0));
}

/** Same deadzone and expo as Agent; presentation only. */
export function shape(v) {
  const value = Number(v);
  if (!Number.isFinite(value)) return 0;
  const bounded = Math.max(-1, Math.min(1, value));
  const magnitude = Math.abs(bounded);
  if (magnitude <= DEADZONE) return 0;
  const scaled = (magnitude - DEADZONE) / (1 - DEADZONE);
  return Math.sign(bounded) * Math.pow(Math.min(1, scaled), EXPO);
}

function sendSticks() {
  if (!ctxRef || !ctxRef.link.online || document.hidden || !document.hasFocus()) return;
  // Agent retains its replay watermark across page mounts and browser reloads.
  const watermark = ctxRef.state()?.pad?.seq;
  if (Number.isSafeInteger(watermark)) seq = Math.max(seq, watermark);
  seq += 1;
  const ctx = ctxRef;
  const requestEpoch = lifecycleEpoch;
  ctx.cmd('pad.sticks', {
    op: 'sticks',
    seq,
    lx: round3(axes.lx),
    ly: round3(axes.ly),
    rx: round3(axes.rx),
    ry: round3(axes.ry),
    lt: keyControls?.isHeld('lt') ? 1 : 0,
    rt: keyControls?.isHeld('rt') ? 1 : 0,
    mode: 'drive',
    lease_generation: leaseGeneration,
  }).then((out) => {
    if (ctxRef !== ctx || requestEpoch !== lifecycleEpoch) return;
    if (Number.isSafeInteger(out?.seq)) seq = Math.max(seq, out.seq);
    if (out?.accepted === false && (activeSticks.size || keyControls?.isHeld('lt') || keyControls?.isHeld('rt')) && el.hintText) {
      el.hintText.textContent = out.reason || (out.dropped
        ? '正在同步摇杆序号，请松开后重试' : '摇杆输入未被接受');
    }
  }).catch(() => {});
}

function startStream() {
  if (timer) return;
  sendSticks();
  timer = setInterval(sendSticks, STICK_MS);
}

function stopStream(sendStop) {
  clearInterval(timer);
  timer = 0;
  keyControls?.reset();
  if (sendStop && ctxRef && ctxRef.link.online) {
    // Leaving releases page ownership and parks; policy shutdown is separate.
    if (Number.isSafeInteger(leaseGeneration)) {
      ctxRef.cmd('pad.op', { op: 'control', on: false, lease_generation: leaseGeneration }).catch(() => {});
    }
  }
}

function visibilityChanged() {
  if (document.hidden) suspendDriving();
}

function suspendDriving() {
  lifecycleEpoch += 1;
  initPending = false;
  drivePending = false;
  activeSticks.clear();
  axes.lx = axes.ly = axes.rx = axes.ry = 0;
  for (const [knob, cx, cy] of [[el.knobL, 182, 176], [el.knobR, 310, 238]]) {
    knob?.classList.remove('is-live');
    knob?.setAttribute('cx', cx);
    knob?.setAttribute('cy', cy);
  }
  stopStream(true);
  leaseGeneration = null;
}

function stopStickInput() {
  sendSticks();
  if (ctxRef?.link.online && Number.isSafeInteger(leaseGeneration)) {
    ctxRef.cmd('pad.stop', { lease_generation: leaseGeneration }).catch(() => {});
  }
}

function round3(v) {
  return Math.round(Number(v) * 1000) / 1000;
}

/* ---------------------------------------------------------------- 按键 */
async function tapKey(key, node) {
  if (!ctxRef) return;
  if (key === 'start') {
    // Virtual Start initializes only; the top bar remains the emergency stop.
    if (initPending || drivePending) return;
    if (Number.isSafeInteger(leaseGeneration)) {
      if (ctxRef.state?.()?.pad?.armed) {
        toast('请先点「停止行走」，再初始化站姿', 'warn');
        return;
      }
      const previousContext = ctxRef;
      if (!await drive(false) || ctxRef !== previousContext) return;
    }
    const ctx = ctxRef;
    const epoch = lifecycleEpoch;
    initPending = true;
    try {
      const data = await ctx.cmd('pad.op', { op: 'init' }, { timeout: 8000 });
      if (ctxRef !== ctx || lifecycleEpoch !== epoch) return;
      if (data?.accepted !== true) toast('初始化请求未确认，请检查设备状态', 'warn');
      else toast('已接受初始化请求；不代表已经站稳，请等待状态确认后再点「开始走」', 'ok');
    } catch (err) {
      if (ctxRef === ctx && lifecycleEpoch === epoch) toast(err.message || String(err), 'error');
    } finally {
      if (ctxRef === ctx && lifecycleEpoch === epoch) initPending = false;
    }
    return;
  }
  try {
    await ctxRef.run('pad.op', { op: 'key', key, lease_generation: leaseGeneration });
  } catch { /* 已提示 */ }
}

function drive(on) {
  if (!ctxRef || initPending || drivePending || (!on && !Number.isSafeInteger(leaseGeneration))) return;
  const ctx = ctxRef;
  const requestEpoch = ++lifecycleEpoch;
  drivePending = true;
  const request = { op: 'control', on };
  if (!on) {
    request.lease_generation = leaseGeneration;
    // Stop heartbeats before retiring the lease; keep its token for exit retries.
    stopStream(false);
    activeSticks.clear();
    axes.lx = axes.ly = axes.rx = axes.ry = 0;
  }
  return ctx.run('pad.op', request).then((result) => {
    // A response belongs to its original mount/request, never the current page.
    if (ctxRef !== ctx || requestEpoch !== lifecycleEpoch) {
      if (on && Number.isSafeInteger(result?.lease_generation) && ctx.link.online) {
        ctx.cmd('pad.op', { op: 'control', on: false, lease_generation: result.lease_generation }).catch(() => {});
      }
      return;
    }
    if (on && result?.drive_state !== 'owned') {
      toast('设备尚未确认网页控制权，摇杆保持关闭', 'warn');
      return;
    }
    if (!on) {
      leaseGeneration = null;
      stopStream(false);
      return true;
    }
    if (!Number.isSafeInteger(result?.lease_generation)) {
      toast('设备未返回有效的驾驶会话，摇杆保持关闭', 'warn');
      return;
    }
    leaseGeneration = result.lease_generation;
    // Input made while confirmation was pending is not a queued movement command.
    activeSticks.clear();
    axes.lx = axes.ly = axes.rx = axes.ry = 0;
    stopStream(false);
    if (document.hidden || !document.hasFocus()) {
      if (ctx.link.online) ctx.cmd('pad.op', { op: 'control', on: false, lease_generation: leaseGeneration }).catch(() => {});
      leaseGeneration = null;
      return false;
    }
    return true;
  }).catch((err) => {
    if (ctxRef !== ctx || requestEpoch !== lifecycleEpoch) return;
    if (on) {
      leaseGeneration = null;
      stopStream(false);
    }
    toast(err?.message || String(err), 'error');
  }).finally(() => {
    if (ctxRef === ctx && requestEpoch === lifecycleEpoch) drivePending = false;
  });
}

async function walk(on) {
  if (!ctxRef || initPending || drivePending) return;
  const ctx = ctxRef;
  if (!Number.isSafeInteger(leaseGeneration)) {
    // Only an explicit walk/stop action acquires control; opening the page does not.
    const acquisition = drive(true);
    const epoch = lifecycleEpoch;
    if (!await acquisition || ctxRef !== ctx || lifecycleEpoch !== epoch) return;
  }
  return setPolicy(on);
}

function setPolicy(on) {
  if (!ctxRef || initPending || drivePending) return;
  if (!Number.isSafeInteger(leaseGeneration)) {
    toast('请先接管遥控，再启动或停止策略', 'warn');
    return;
  }
  const ctx = ctxRef;
  const generation = leaseGeneration;
  const epoch = ++lifecycleEpoch;
  drivePending = true;
  stopStream(false);
  activeSticks.clear();
  axes.lx = axes.ly = axes.rx = axes.ry = 0;
  return ctx.run('pad.op', {op: 'policy', on, lease_generation: generation}).then(result => {
    if (ctxRef !== ctx || lifecycleEpoch !== epoch) {
      if (ctx.link.online) ctx.cmd('pad.op', {op: 'control', on: false, lease_generation: generation}).catch(() => {});
      return;
    }
    if (document.hidden || !document.hasFocus()) {
      if (ctx.link.online) ctx.cmd('pad.op', {op: 'control', on: false, lease_generation: generation}).catch(() => {});
      leaseGeneration = null;
      return;
    }
    if (on && result?.drive_state === 'ready') startStream();
    else if (on) toast('策略尚未确认就绪，摇杆保持关闭', 'warn');
    else if (result?.warning) toast(result.warning, 'warn');
  }).catch(err => {
    if (ctxRef === ctx && lifecycleEpoch === epoch) toast(err?.message || String(err), 'error');
  }).finally(() => {
    if (ctxRef === ctx && lifecycleEpoch === epoch) drivePending = false;
  });
}

/* ---------------------------------------------------------------- 扫描/配对 */
async function scan() {
  if (!ctxRef) return;
  try {
    const res = await ctxRef.run('pad.op', { op: 'scan' });
    toast(res?.found ? `扫到 ${res.found} 个设备` : '没扫到设备：检查 USB 或系统蓝牙配对', res?.found ? 'ok' : 'warn');
  } catch { /* 已提示 */ }
}

async function pair(path) {
  if (!ctxRef) return;
  try {
    const res = await ctxRef.run('pad.op', { op: 'pair', path }, { timeout: 15000 });
    toast(`已选中 ${res?.name || path}`, 'ok');
  } catch { /* 已提示 */ }
}

async function pairWizard() {
  if (!ctxRef) return;
  let chosen = null;
  const list = h('div.stack-8', {}, h('div.hint-line', {}, '先点「扫描」，再选一个设备。无线手柄请先在系统里做蓝牙配对。'));
  const ok = await ctxRef.confirm({
    title: '配对向导',
    sub: '选设备 → 打开它 → 回这一页试摇杆',
    body: h('div.stack', {},
      h('div.row', {}, btn('扫描', { icon: 'refresh', onClick: async () => {
        try {
          const res = await ctxRef.run('pad.op', { op: 'scan' });
          list.replaceChildren();
          const devs = res?.devices || [];
          if (!devs.length) {
            list.append(h('div.note.note-warn', {}, icon('alert', 15),
              h('div', {}, '没扫到 /dev/input 里的手柄。插 USB 线试一次；无线要先在系统蓝牙里配好。')));
            return;
          }
          for (const d of devs) {
            list.append(h('button', {
              class: 'wifi-item', type: 'button',
              onclick: (e) => {
                chosen = d.path || d.name;
                for (const b of list.querySelectorAll('.wifi-item')) b.style.background = '';
                e.currentTarget.style.background = 'var(--brand-050)';
              },
            }, icon('pad', 15), h('span.ssid', d.name || d.path), h('span.sig', d.kind || '')));
          }
        } catch { /* 已提示 */ }
      } })),
      list),
    okText: '用它',
  });
  if (!ok || !chosen) return;
  await pair(chosen);
}

/* ---------------------------------------------------------------- 绑定表 */
function buildBindings(ctx) {
  const pad = get(ctx.state(), 'pad.bindings', {}) || {};
  if (!el.bindList) return;
  el.bindList.replaceChildren(...BIND_KEYS.map(([key, label]) => {
    const sel = selectEl(ACTIONS, pad[key] || 'none', (v) => {
      ctx.run('pad.op', { op: 'bind', button: key, slot: v })
        .then(() => toast(`${label} → ${ACTIONS.find((a) => a.value === v)?.label || v}`, 'ok', 2000))
        .catch(() => {});
    }, { label: `${label} 绑定的动作` });
    sel.dataset.key = key;
    return h('div.bind-row', {}, h('span.bind-key', label), sel);
  }));

  // 状态回来时同步一次（别人改了绑定也能看到）
  unsubBind = ctx.store.subscribe(() => {
    const b = get(ctx.state(), 'pad.bindings', {}) || {};
    for (const sel of el.bindList.querySelectorAll('select[data-key]')) {
      const v = b[sel.dataset.key] || 'none';
      if (sel.value !== v) sel.value = v;
    }
  });
}

let unsubBind = null;
