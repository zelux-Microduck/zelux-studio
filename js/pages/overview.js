/* 总控：姿态、设备状态和仪表。 */

import { h, icon, btn, chip, card, fmt, get, DASH, batteryReading } from '../ui.js';
import { createDuck } from '../duck2d.js';
import { hasFreshJointPositions } from '../servo-maintenance.js';
import { link } from '../link.js';

let duck = null;
let el = {};
let unsub = null;
let unsubStatus = null;

const POSTURE_COPY = {
  absent: { say: '还没连上主控', hint: '检查电源和总线，再刷新这一页', next: null },
  starting: { say: '主控在启动', hint: '等它自检完，先别动鸭子', next: null },
  limp: { say: '现在是卸力状态', hint: '扶稳它，再让它站起来', next: { label: '站起来', act: 'stand' } },
  homing: { say: '正在校 0 位', hint: '别碰它，几秒就好', next: null },
  holding: { say: '站着，随时可以走', hint: '推手柄摇杆，或点「开始走」', next: { label: '开始走', act: 'walk' } },
  walking: { say: '正在走', hint: '摇杆回中可将速度归零，需要急停时点顶栏「卸力」', next: { label: '停下来', act: 'stop' } },
  sitting: { say: '坐着', hint: '点「站起来」回到站姿', next: { label: '站起来', act: 'stand' } },
  servo_session: { say: '正在调试舵机', hint: '调试结束后，可在舵机页交还控制权', next: { label: '回舵机页', act: 'servos' } },
};

export function page(ctx) {
  const stageCanvas = h('canvas', { 'aria-label': 'MicroDuck 当前三维姿态模型，可拖动旋转查看' });

  const canvasBox = h('div.stage-canvas-box', {}, stageCanvas);
  const stateText = h('div.stage-state', { class: 'live-num' }, DASH);
  const hintText = h('div.stage-hint', {}, '等第一条状态…');
  const nextBtn = btn('去舵机页', { kind: 'primary', onClick: () => ctx.go('/servos') });
  const stageChips = h('div.row', {});
  const netText = h('div.stage-net', {});
  const viewSeg = h('div.seg', { role: 'group', 'aria-label': '视图' },
    h('button', { type: 'button', 'aria-pressed': 'true', 'data-v': 'side' }, '3/4 视角'),
    h('button', { type: 'button', 'aria-pressed': 'false', 'data-v': 'front' }, '正视'));
  const resetViewBtn = btn('回正', { kind: 'ghost', size: 'sm', onClick: () => duck?.resetView() });

  const stage = h('section.panel-stage.stage.on-stage', { 'aria-label': 'MicroDuck 姿态舞台' },
    h('div.stage-top', {}, h('div.stage-eyebrow', 'Stage · 姿态'), h('div.row', {}, stageChips, viewSeg, resetViewBtn)),
    canvasBox,
    h('div.stage-bottom', {},
      h('div.grow', {}, stateText, hintText),
      h('div.stack-8', { style: { alignItems: 'flex-end' } }, nextBtn, netText)));

  viewSeg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    for (const x of viewSeg.querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
    duck?.setMode(b.dataset.v);
  });

  const devices = [
    ['舵机', 'servo', '/servos'], ['IMU 方向', 'imu', '/imu'], ['手柄', 'pad', '/pad'],
  ].map(([title, symbol, path]) => {
    const detail = h('span.cs');
    const button = h('button.check-item', { type: 'button', onclick: () => ctx.go(path) },
      h('span.top', {}, h('span.idx', {}, icon(symbol, 14)), h('span.ct', title)), detail);
    return { button, detail };
  });
  const devicesCard = card({ title: '设备状态' }, h('div.checklist', {}, ...devices.map(d => d.button)));

  /* ---------------- 仪表带 ---------------- */
  const gauges = h('div.gauges');
  const G = {
    cpu: gauge('主控温度', 'cpu'),
    bat: gauge('电量', 'battery'),
    tof: gauge('ToF 最近距离', 'tof'),
    fan: gauge('风扇转速', 'fan'),
    ai: gauge('AI 时延', 'ai'),
    train: gauge('训练槽位', 'train'),
  };
  Object.values(G).forEach((g) => gauges.append(g.el));

  const pageEl = h('div.page', {},
    h('div.page-head', {},
      h('div', {},
        h('h1.page-title', '总控'),
        h('div.page-desc', '一眼看清它现在是什么状态、下一步该做什么。')),
      h('div.page-head-actions', {},
        btn('舵机页', { icon: 'servo', onClick: () => ctx.go('/servos') }),
        btn('去 AI', { icon: 'ai', onClick: () => ctx.go('/ai') }))),
    stage,
    devicesCard,
    gauges);

  el = {
    stageCanvas, stateText, hintText, nextBtn, stageChips, netText,
    devices, gauges, pageEl,
  };

  duck = createDuck(stageCanvas, { mode: 'side', pageScroll: true, centerX: 0.58, fill: 0.82 });
  duck.setPose(null, true);
  return pageEl;
}

export function mount(ctx) {
  unsub = ctx.store.subscribe(() => paint(ctx));
  unsubStatus = ctx.link.onStatus(() => paint(ctx));
  window.addEventListener('resize', onResize);
}

export function unmount() {
  if (unsub) unsub();
  unsub = null;
  unsubStatus?.();
  unsubStatus = null;
  window.removeEventListener('resize', onResize);
  duck?.destroy();
  duck = null;
  el = {};
}

function onResize() {
  duck?.redraw();
}

/* ---------------------------------------------------------------- 绘制 */
function paint(ctx) {
  const st = ctx.state();
  if (!el.stateText) return;

  const fresh = ctx.link.online && ctx.store.get('frameFresh');
  const inspecting = st?.servo_session && st.servos?.bus === 'taken';
  // After maintenance, cached register samples can outlive the joint feedback.
  if (fresh && (inspecting || ctx.link.hello?.caps?.sim)) duck?.setState(st);
  else duck?.setState({
    robot: fresh && hasFreshJointPositions(st?.robot) ? st.robot : undefined,
    imu: fresh ? st?.imu : undefined,
  });

  // 状态一句话
  const estop = get(st, 'estop.state');
  const posture = get(st, 'posture');
  const copy = POSTURE_COPY[posture] || { say: '状态未知', hint: '等设备上报', next: null };
  if (estop === 'confirmed') {
    el.stateText.textContent = '已急停：全部舵机卸力';
    el.hintText.textContent = '扶稳鸭子；重新加力要去舵机页接管总线。';
    setNext(el.nextBtn, { label: '去舵机页', act: 'servos' }, ctx);
  } else if (estop === 'unavailable') {
    el.stateText.textContent = '急停没生效';
    el.hintText.textContent = get(st, 'estop.why', '总线没响应，直接断电') || '总线没响应，直接断电';
    setNext(el.nextBtn, null, ctx);
  } else {
    // "主控没在跑"在模拟模式下是正常的，不该让人以为接线坏了。
    const sim = link.hello?.caps?.sim;
    if (posture === 'absent' && sim) {
      el.stateText.textContent = '模拟模式：没有实时控制层';
      el.hintText.textContent = '页面与协议都是真的，机器人在主板上才动；接上主板这里会显示真实姿态';
      setNext(el.nextBtn, null, ctx);
    } else {
    el.stateText.textContent = copy.say;
    el.hintText.textContent = copy.hint;
    setNext(el.nextBtn, copy.next, ctx);
    }
  }

  // 舞台上的小徽章
  const modeText = st?.mode === 'motion' ? '运动模式' : st?.mode === 'commissioning' ? '标定模式' : DASH;
  const battery = batteryReading(st?.battery);
  setStageChips(st, modeText, battery);

  // 在线/延迟（右下角）
  const age = st && st.ts ? Math.max(0, Date.now() / 1000 - st.ts) : null;
  const lat = ctx.link.latency;
  el.netText.replaceChildren();
  const online = ctx.link.online;
  el.netText.append(
    h('span', { class: online ? 'ok' : 'bad' }, online ? '● 在线' : '○ 离线'),
    h('span', {}, lat == null ? '延迟 —' : `延迟 ${fmt.int(lat)} ms`),
    h('span', {}, age == null ? '10 Hz' : `数据 ${age < 1 ? '<1' : fmt.int(age)} s 前`),
  );

  paintDevices(ctx, st);
  paintGauges(st, battery);
}

function setNext(btnEl, next, ctx) {
  if (!next) {
    btnEl.hidden = true;
    return;
  }
  btnEl.hidden = false;
  btnEl.replaceChildren(h('span', {}, next.label));
  btnEl.onclick = () => {
    if (next.act === 'servos') { ctx.go('/servos'); return; }
    if (next.act === 'stop') { ctx.run('pad.op', { op: 'stop' }); return; }
    ctx.run('pad.op', { op: 'skill', name: next.act }).catch(() => {});
  };
}

function gauge(label, key) {
  const v = h('div.gv', {}, DASH);
  const s = h('div.gs', {}, '');
  const box = h('div.gauge', { dataset: { key } }, h('div.gl', label), v, s);
  return { el: box, v, s };
}

function setStageChips(st, modeText, battery) {
  const items = [];
  items.push(chip(modeText, st?.mode === 'motion' ? 'ok' : 'warn'));
  if (battery.summary) items.push(chip(`电池 ${battery.summary}`, battery.level ? 'danger' : ''));
  el.stageChips.replaceChildren(...items);
}

/* ---------------------------------------------------------------- 设备状态 */
function maintenanceOnlineCount(st) {
  const servos = st?.servos;
  if (!st?.servo_session || servos?.bus !== 'taken' || servos.source !== 'robotd'
      || !Number.isFinite(st.ts) || !Number.isFinite(servos.ts)) return null;
  // Both timestamps use the board clock. The frame timestamp is rounded to milliseconds.
  const age = st.ts - servos.ts;
  if (age <= -0.001 || age >= 2.001) return null;
  const itemIds = Array.isArray(servos.items) ? servos.items.map(row => row?.id) : null;
  const ids = servos.ids ?? itemIds;
  if (!Array.isArray(ids) || servos.online !== ids.length
      || !ids.every(id => Number.isInteger(id) && id >= 0 && id < 254)) return null;
  const responders = new Set(ids);
  if (responders.size !== ids.length || (itemIds && (itemIds.length !== ids.length
      || new Set(itemIds).size !== ids.length || itemIds.some(id => !responders.has(id))))) return null;
  return ids.length;
}

function paintDevices(ctx, st) {
  const [servoCard, imuCard, padCard] = el.devices;
  if (!ctx.link.online || !ctx.store.get('frameFresh')) {
    for (const device of el.devices) {
      const waiting = ctx.link.online ? (device === servoCard ? '在线数量暂不可用' : '等待设备状态') : '等待主控连接';
      setDeviceStatus(device, waiting);
    }
    return;
  }
  const agentSim = ctx.link.hello?.caps?.sim;
  const management = st?.imu?.management;
  const runtimeSim = management?.runtime?.simulated;
  if (agentSim === true || management?.simulated === true || runtimeSim === true) {
    setDeviceStatus(servoCard, '模拟模式');
  } else {
    const inMaintenance = st?.servo_session && st.servos?.bus === 'taken';
    let count = null;
    if (agentSim === false && management?.available === true && management.simulated === false && runtimeSim === false) {
      count = maintenanceOnlineCount(st);
      // robotd publishes this position array only after the full physical batch read succeeds.
      if (count === null && hasFreshJointPositions(st?.robot)) count = st.robot.state.joints.length;
    }
    const text = count === null ? '在线数量暂不可用' : `${count} 颗在线`;
    setDeviceStatus(servoCard, inMaintenance ? `${text} · 调试中` : text,
      count > 0 && !inMaintenance ? 'done' : 'todo');
  }

  const imu = st?.imu || {};
  const wizard = imu.wizard || {};
  const solved = wizard.result && wizard.result.ok;
  const imuDone = Boolean(imu.calibrated);
  const imuSteps = (wizard.steps || []).filter((s) => s.done).length;
  const imuManagement = imu.management || {};
  const imuReady = imu.device_ready === true || imu.ok === true
    || (get(imuManagement, 'available') === true
      && get(imuManagement, 'simulated') !== true
      && get(imuManagement, 'sensor.ready') === true);
  const mountStatus = get(imuManagement, 'mount_calibration.status');

  const pad = st?.pad || {};
  const padDone = Boolean(pad.connected || pad.virtual);
  const bound = Object.keys(pad.bindings || {}).length;

  const imuDeviceText = imuReady
    ? `传感器在线${imu.model ? ` · ${imu.model}` : get(imuManagement, 'runtime.model') ? ` · ${get(imuManagement, 'runtime.model')}` : ''}`
    : `设备状态未就绪：${imu.device_reason || imu.reason || imuManagement.error || '等待最新状态'}`;
  const imuTaskText = imuDone
    ? `机体对齐已应用${imu.residual_deg == null ? '' : `，残差 ${fmt.deg(imu.residual_deg)}`}`
    : solved
      ? '对齐已解算，等待写入'
      : wizard.running
        ? `正在采集第 ${imuSteps + 1}/5 步`
        : mountStatus === 'pending_restart'
          ? '标定配置待重启生效'
          : imuReady
            ? '待完成机体对齐标定'
            : '设备恢复后再进行机体对齐标定';
  setDeviceStatus(imuCard, `${imuDeviceText}。${imuTaskText}`, !imuReady ? 'fail' : imuDone || solved ? 'done' : 'todo');
  const padText = pad.connected
    ? `${pad.name || '手柄'}已连接，已绑定 ${bound} 个按键`
    : pad.virtual ? '正在使用虚拟手柄' : '可连接 USB 手柄或打开虚拟手柄';
  setDeviceStatus(padCard, padText, padDone ? 'done' : 'todo');
}

function setDeviceStatus({ button, detail }, text, state = 'todo') {
  if (button.dataset.state !== state) button.dataset.state = state;
  if (detail.textContent !== text) detail.textContent = text;
}

/* ---------------------------------------------------------------- 仪表 */
function paintGauges(st, battery) {
  const temp = get(st, 'cpu.temp');
  const q = (key) => el.gauges?.querySelector(`[data-key="${key}"]`) || null;

  writeGauge(q('cpu'), temp === undefined ? DASH : fmt.f1(temp), '℃',
    get(st, 'cpu.load') === undefined ? '负载 —' : `负载 ${fmt.f2(get(st, 'cpu.load'))}`,
    temp !== undefined && temp >= 80 ? 'bad' : temp !== undefined && temp >= 70 ? 'warn' : '');

  writeGauge(q('battery'), battery.value, battery.unit, battery.detail, battery.level);

  const near = get(st, 'tof.nearest_mm');
  const action = get(st, 'tof.avoid.action');
  const actionCN = { clear: '直行', slow: '减速', turn: '绕行', stop: '停车' }[action] || '—';
  writeGauge(q('tof'), near === undefined ? DASH : fmt.int(near), 'mm',
    `避障 ${actionCN}${get(st, 'tof.avoid.on') ? '' : '（未开）'}`,
    action === 'stop' ? 'bad' : action === 'slow' ? 'warn' : '');

  const fans = get(st, 'fan.items', []) || [];
  const rpms = fans.map((f) => f.rpm).filter((x) => typeof x === 'number' && x > 0);
  const fanMode = get(st, 'fan.mode') === 'manual' ? '手动' : '自动';
  writeGauge(q('fan'), rpms.length ? fmt.int(Math.max(...rpms)) : '—', rpms.length ? 'RPM' : '',
    `风扇 ${fmt.pct(get(st, 'fan.pct'))} · ${fanMode}`, '');

  const aiMs = get(st, 'ai.latency_ms');
  writeGauge(q('ai'), aiMs === undefined ? DASH : fmt.int(aiMs), 'ms',
    aiMs !== undefined && aiMs < 2000 ? '< 2 s 达标' : get(st, 'ai.ready') ? '超过 2 s' : '没配模型',
    aiMs === undefined ? '' : aiMs < 2000 ? '' : 'warn');

  const slots = get(st, 'train.slots', []) || [];
  const loaded = slots.filter((s) => s.model).length;
  const running = slots.find((s) => s.running);
  writeGauge(q('train'), `${loaded}`, `/ ${slots.length || 6}`,
    running ? `运行中：${slotCN(running.slot)}` : '没有运行中的策略',
    get(st, 'train.recording') ? 'warn' : '');
}

function writeGauge(box, value, unit, sub, kind) {
  if (!box) return;
  const v = box.querySelector('.gv');
  const s = box.querySelector('.gs');
  v.replaceChildren(h('span.live-num', String(value)));
  if (unit) v.append(h('span.unit', unit));
  s.textContent = sub;
  box.classList.toggle('is-warn', kind === 'warn');
  box.classList.toggle('is-bad', kind === 'bad');
}

function slotCN(slot) {
  return {
    walk: '走路', sitstand: '坐下站起', ground_pick: '捡东西',
    kick_left: '左踢', kick_right: '右踢', roulade: '前滚翻', stand: '站好',
  }[slot] || slot || DASH;
}
