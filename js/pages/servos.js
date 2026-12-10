/* 舵机页：接管会话 + 15 颗分组表 + 零位微调 + 官方姿势 + 寄存器编辑。
   危险寄存器（5/6/8/9/11/18/19/33）先标红，写入前再确认一次。 */

import {
  h, icon, btn, card, chip, fmt, get, DASH, selectEl, toast, toastError,
} from '../ui.js';
import { createDuck, JOINTS } from '../duck2d.js';
import { legIdsMirrored } from '../servo-mapping.js';
import { maintenanceView, servoPreviewState, confirmedCenter, jointGroups } from '../servo-maintenance.js';

const REGS = [
  [5, 'ID'], [6, '波特率'], [8, '应答级别'], [9, '最小限位'], [11, '最大限位'],
  [16, '最大扭矩'], [18, '相位'], [19, '卸载条件'], [21, '位置环 P'],
  [22, '位置环 D'], [23, '位置环 I'], [24, '最小启动扭矩'],
  [26, '正向不灵敏区'], [27, '负向不灵敏区'],
  [31, '零位偏移'], [33, '运行模式'], [40, '扭矩开关'], [41, '加速度'],
  [42, '目标位置'], [46, '运行速度'], [48, '转矩限制'], [50, '运行位置 P'], [51, '运行位置 D'],
];

const DANGER = {
  5: '改 ID 后这颗就再也找不到了，只能单独接上、用新 ID 重新扫。',
  6: '改了波特率整条总线立刻失联，得单颗用默认波特率救回来。',
  8: '应答级别改成不回复，之后所有读取都会超时。',
  9: '限位设反会让关节顶死在机构上，堵转几秒就烫手。',
  11: '限位设反会让关节顶死在机构上，堵转几秒就烫手。',
  18: '方向反了姿势就是镜像的，两条腿会互相打架。',
  19: '关掉卸载保护后堵转不卸力，会烧线圈。',
  33: '运行模式不对时，位置指令会变成电机一直转。',
};

const POSE_OPTIONS = [
  { value: '', label: '选择官方姿势…' },
  { value: 'zero', label: '官方零位' },
  { value: 'stand', label: '站立姿势' },
  { value: 'sit', label: '坐下姿势' },
  { value: 'fold', label: '折叠姿势' },
];

let duck = null;
let unsub = null;
let unsubLink = null;
let pageCtx = null;
let expanded = null;
let readCache = new Map();
let el = {};
let lastMaintenanceKey = '';
const sliderLastSent = new Map();
const sliderQueue = new Map();
let maintenanceGeneration = 0;
const sliderDragging = new Set();

export function page(ctx) {
  pageCtx = ctx;
  expanded = null;
  readCache = new Map();

  const canvas = h('canvas', { 'aria-label': 'MicroDuck 真实三维模型，点舵机可展开对应行，拖动可旋转' });
  const viewSeg = h('div.seg', {},
    h('button', { type: 'button', 'aria-pressed': 'true', 'data-v': 'side' }, '侧视'),
    h('button', { type: 'button', 'aria-pressed': 'false', 'data-v': 'front' }, '正视'));

  const poseSelect = selectEl(POSE_OPTIONS, '', async (v) => {
    if (!v || poseSelect.disabled || !session(ctx) || !maintenanceView(ctx.state()).operations.pose) return;
    const label = POSE_OPTIONS.find(option => option.value === v).label;
    poseSelect.value = '';
    poseSelect.disabled = true;
    poseSelect.setAttribute('aria-busy', 'true');
    poseSelect.options[0].text = `正在缓慢移至${label}…`;
    try {
      const res = await ctx.run('servo.pose', { name: v }, { timeout: 130000 });
      if (res?.confirmed === true) toast(`15 颗舵机已到达${label}`, 'ok');
      else toast(`${label}尚未确认到位`, 'warn');
    } catch { /* ctx.run displays the device error */ }
    finally {
      poseSelect.removeAttribute('aria-busy');
      poseSelect.options[0].text = POSE_OPTIONS[0].label;
      if (el.poseSelect === poseSelect && pageCtx === ctx) paint(ctx);
    }
  }, { label: '官方姿势' });

  const centerAllBtn = btn('一键中位', { kind: 'primary', onClick: () => centerServos(ctx, maintenanceView(ctx.state()).joints.map(joint => joint.id)) });
  const centerUndoBtn = btn('撤销中位', { icon: 'refresh', onClick: () => undoCenter(ctx) });
  const undoTrimBtn = btn('撤销微调', { onClick: () => ctx.run('servo.undo', {}).then(() => toast('已撤销微调', 'ok')).catch(() => {}) });
  const holdAllBtn = btn('全部保持', { onClick: () => torque(true) });
  const relaxAllBtn = btn('全部松开', { kind: 'warn', onClick: () => torque(false) });
  const readAllBtn = btn('读取全部', { icon: 'refresh', onClick: () => readAll() });
  const draftReviewBtn = btn('查看标定差异', { onClick: () => reviewDraft(ctx) });
  draftReviewBtn.hidden = true;
  const actCard = card({ title: '标定动作', sub: '都需要先接管总线' },
    h('div.stack-8', {},
      h('div.row.wrap', {}, poseSelect,
        centerAllBtn, centerUndoBtn,
        undoTrimBtn, draftReviewBtn),
      h('div.divider'),
      h('div.row.wrap', {},
        holdAllBtn, relaxAllBtn),
      h('div.hint-line', {}, '执行官方姿势时请全程支撑机体。动作失败或连接中断时会尝试全部卸力；需要立即松开可按顶栏急停。')));

  const board = h('div.srv-board');
  const scroll = h('div.srv-scroll', {}, board);

  const takeover = h('div.takeover');
  const directionApplyBtn = btn('应用软件配置', { disabled: !ctx.link?.online, onClick: () => applySavedDirections(ctx) });
  const mirrorBtn = btn('镜像左右腿 ID', { disabled: !ctx.link?.online, onClick: () => mirrorLegs(ctx) });
  const mappingDesc = h('div.page-desc', '正在读取维护能力…');
  const protocolBtn = btn('舵机协议', { disabled: !ctx.link?.online, onClick: () => configureProtocol(ctx) });
  const header = h('div.row-between', {},
    h('div', {},
      h('h1.page-title', '舵机'),
      mappingDesc),
    h('div.page-head-actions', {},
      directionApplyBtn,
      protocolBtn,
      mirrorBtn,
      readAllBtn,
      btn('回总控', { onClick: () => ctx.go('/') })));

  const modelCard = card({ title: '姿态', sub: 'MicroDuck 三维模型', tight: true },
    h('div.srv-visual', {}, h('div.panel-stage.on-stage', { style: { padding: '8px' } }, canvas),
      h('div.row-between', { style: { marginTop: '8px' } }, viewSeg, h('span.hint-line', {}, '点关节高亮'))));
  modelCard.hidden = true;
  const pageEl = h('div.page', {}, header, takeover,
    h('div.srv-layout', {},
      h('div.stack', {},
        modelCard,
        actCard),
      card({ title: '舵机控制', sub: '每颗独立设置：目标位置、保持、中位、软件方向；方向保存后点页顶应用' }, scroll,
        h('div.hint-line', { style: { marginTop: '8px' } },
          '先打开该舵机的“保持”开关，再拖动位置滑块；“中位”会先显示设备的校准预览，请先扶稳机构。'))));

  el = { canvas, viewSeg, board, takeover, actCard, poseSelect, scroll, centerAllBtn, centerUndoBtn, directionApplyBtn, mirrorBtn, mappingDesc, modelCard, readAllBtn, undoTrimBtn, holdAllBtn, relaxAllBtn, draftReviewBtn };

  viewSeg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    for (const x of viewSeg.querySelectorAll('button')) x.setAttribute('aria-pressed', String(x === b));
    duck?.setMode(b.dataset.v);
  });

  return pageEl;
}

export function mount(ctx) {
  pageCtx = ctx;
  unsub = ctx.store.subscribe(() => paint(ctx));
  unsubLink = ctx.link.onStatus?.(() => {
    if (!ctx.link.online) {
      maintenanceGeneration += 1;
      el.draftReviewBtn.hidden = true;
    }
  });
  paint(ctx);
}

async function refreshDirectionSupport(ctx, lookup) {
  try {
    const status = await ctx.cmd('servo.direction', { action: 'status' }, { timeout: 8000 });
    if (pageCtx !== ctx || el.directionLookup !== lookup || status?.schema !== 'zelux.servo-directions/v1' || !Array.isArray(status.ids)) return;
    el.directionSupport = { ids: status.ids, mirror: typeof status.leg_mapping?.runtime === 'boolean' };
    paint(ctx);
  } catch { /* A daemon without software directions can still expose other maintenance operations. */ }
}

export function unmount() {
  maintenanceGeneration += 1;
  sliderQueue.clear();
  sliderLastSent.clear();
  sliderDragging.clear();
  if (unsub) unsub();
  unsub = null;
  unsubLink?.();
  unsubLink = null;
  pageCtx = null;
  duck?.destroy();
  duck = null;
  el = {};
  expanded = null;
  readCache = new Map();
  lastMaintenanceKey = '';
}

/* ---------------------------------------------------------------- 状态 */
function session(ctx) {
  return ctx.state()?.servo_session || null;
}

function paint(ctx) {
  const st = ctx.state() || {};
  const sess = st.servo_session;
  const online = ctx.link.online;
  const items = get(st, 'servos.items', []) || [];
  const draft = get(st, 'servos.draft', {}) || {};
  const view = maintenanceView(st);
  const caps = view.operations;
  // Outside a lease, saving software direction settings remains available on supported daemons.
  if (online && !sess && !el.directionLookup) {
    el.directionLookup = {};
    refreshDirectionSupport(ctx, el.directionLookup);
  } else if (!online || sess) {
    el.directionLookup = el.directionSupport = null;
  }
  el.mappingDesc.textContent = view.reason || `设备报告 ${view.joints.length} 个关节 · ${view.profileId || '维护配置'}`;
  el.mirrorBtn.textContent = legIdsMirrored(st) ? '恢复左右腿 ID' : '镜像左右腿 ID';
  const directionAvailable = sess ? caps.direction : Boolean(el.directionSupport);
  el.mirrorBtn.disabled = !online || !directionAvailable || !(view.model || (!sess && el.directionSupport?.mirror)) || directionRestarting;
  el.directionApplyBtn.disabled = !online || !directionAvailable;
  const preview = servoPreviewState(st, online && ctx.store.get('frameFresh'), view);
  el.modelCard.hidden = !preview;
  paintTakeover(ctx, sess, online, draft, view);

  if (preview) {
    if (!duck) {
      const mode = el.viewSeg.querySelector('[aria-pressed="true"]').dataset.v;
      duck = createDuck(el.canvas, { mode, fill: 0.76 });
      duck.onPick = id => focusJoint(id, false);
    }
    duck.setState(preview);
    duck.setHighlight(expanded);
  } else if (duck) {
    duck.destroy();
    duck = null;
    // Disposing the renderer releases its WebGL context. Re-enter with a fresh canvas.
    const canvas = el.canvas.cloneNode(false);
    el.canvas.replaceWith(canvas);
    el.canvas = canvas;
  }
  const key = JSON.stringify([view, Boolean(sess), sess?.since, online]);
  if (key !== lastMaintenanceKey) {
    lastMaintenanceKey = key;
    maintenanceGeneration += 1;
    sliderQueue.clear();
    sliderDragging.clear();
    readCache.clear();
    if (!view.joints.some(joint => joint.id === expanded)) expanded = null;
    buildTable(ctx, items, view);
  }
  updateRows(items, draft, sess, view);
  el.poseSelect.disabled = !online || !sess || !caps.pose || el.poseSelect.hasAttribute('aria-busy');
  el.poseSelect.title = sess && view.model && !caps.pose ? '请更新配套的设备 Agent 和舵机驱动以启用受控回位' : '';
  el.centerAllBtn.disabled = !online || !sess || !caps.center;
  el.centerUndoBtn.disabled = !online || !sess || !caps.restore;
  el.readAllBtn.disabled = !online || !sess || !caps.read;
  el.draftReviewBtn.hidden = !canReviewDraft(ctx, st, view);
  el.draftReviewBtn.disabled = Boolean(el.reviewPending);
  el.undoTrimBtn.disabled = !online || !sess || !caps.trim;
  el.holdAllBtn.disabled = el.relaxAllBtn.disabled = !online || !sess || !caps.torque;
}

function paintTakeover(ctx, sess, online, draft, view) {
  const active = !!sess;
  // Telemetry must not replace the hovered/focused action button.
  if (!el.takeoverAction || el.takeoverActive !== active) {
    el.takeoverActive = active;
    el.takeoverText = h('span.grow');
    el.takeoverAction = active
      ? btn('交还主程序', { size: 'sm', onClick: () => release(ctx) })
      : btn('开始调舵机', { kind: 'primary', size: 'sm', onClick: () => take(ctx) });
    el.takeover.className = active ? 'takeover is-on' : 'takeover';
    el.takeover.replaceChildren(icon(active ? 'check' : 'alert', 15), el.takeoverText, el.takeoverAction);
  }
  const text = active
    ? `已接管总线 · ${sess.online ?? '—'}/${view.joints.length || '—'} 在线 · ${sess.holding ?? '—'} 颗保持`
      + (sess.took_ms != null ? ` · ${sess.took_ms} ms` : '')
      + (draft.dirty ? ` · ${draft.dirty} 颗舵机的草稿与主控标定档有差异` : '')
    : online
      ? '当前可查看关节位置。需要校准或调整时，点「开始调舵机」。'
      : '连接断了：接管要先连上设备。';
  if (el.takeoverText.textContent !== text) el.takeoverText.textContent = text;
  el.takeoverAction.disabled = !online;
}

async function take(ctx) {
  if (!window.confirm("开始舵机维护前，请固定支撑机体，确保腿部与舵机转动区域无人接触。\n进入不会自动归位或改变扭矩；后续调节可能引起关节运动。\n确认已固定支撑并开始维护？")) return;
  try {
    const res = await ctx.run('servo.bus', { op: 'take', supported: true }, { timeout: 15000 });
    toast(`已接管：${res?.online ?? '—'} 颗在线${res?.missing?.length ? `，缺 ${res.missing.join('、')}` : ''}`, 'ok', 4200);
  } catch { /* 已提示 */ }
}

async function release(ctx) {
  try {
    await ctx.run('servo.bus', { op: 'release' });
    toast('已退出维护；不会自动恢复行走，扭矩保持退出前状态', 'ok');
  } catch { /* 已提示 */ }
}

function torque(on) {
  const view = maintenanceView(pageCtx.state());
  if (!session(pageCtx) || !view.operations.torque) return;
  pageCtx.run('servo.torque', { on, ids: view.joints.map(joint => joint.id) }).then(() => toast(on ? '全部加力' : '全部卸力', on ? 'ok' : 'warn')).catch(() => {});
}

async function centerServos(ctx, ids) {
  if (!session(ctx)) { toast('先接管总线', 'warn'); return; }
  const view = maintenanceView(ctx.state());
  if (!view.operations.center || !ids.length || ids.some(id => !view.joints.some(j => j.id === id))) return;
  const generation = maintenanceGeneration;
  try {
    const plan = await ctx.run('servo.center_plan', { ids }, { timeout: 20000 });
    if (generation !== maintenanceGeneration || pageCtx !== ctx) return;
    let preview;
    try { preview = confirmedCenter(plan, ids, view); }
    catch (error) { toastError(error); return; }
    const ok = await ctx.confirm({
      title: `中位校准 ${preview.ids.length} 颗舵机`,
      message: `请固定支撑机构，将所选关节摆在各自的机械中位并卸力。\n\n${preview.summary}\n\n确认后将写入预览中的目标位置，并保存校准备份。`,
      okText: `确认校准 ${preview.ids.length} 颗`, danger: true,
    });
    if (!ok || generation !== maintenanceGeneration || !session(ctx) || !maintenanceView(ctx.state()).operations.center) return;
    const res = await ctx.run('servo.center', { ids: preview.ids, plan_id: plan.plan_id, confirm: true }, { timeout: 60000 });
    readCache.clear();
    toast(`中位校准完成：${res?.centered?.length ?? preview.ids.length} 颗`, 'ok', 5000);
  } catch { /* ctx.run 已显示设备错误 */ }
}

async function undoCenter(ctx) {
  if (!session(ctx)) { toast('先接管总线', 'warn'); return; }
  if (!maintenanceView(ctx.state()).operations.restore) return;
  const ok = await ctx.confirm({
    title: '撤销上一次中位校准',
    message: '将把上一次校准前保存的舵机偏移写回 EEPROM。请扶稳鸭子。',
    okText: '恢复备份',
    danger: true,
  });
  if (!ok || pageCtx !== ctx || !session(ctx) || !maintenanceView(ctx.state()).operations.restore) return;
  try {
    const res = await ctx.run('servo.center_undo', { confirm: true }, { timeout: 60000 });
    readCache = new Map();
    toast(`已恢复 ${res?.restored?.length || 0} 颗舵机，原备份已归档`, 'ok');
  } catch { /* 已提示 */ }
}

function canReviewDraft(ctx, st, view) {
  const draft = st?.servos?.draft;
  return pageCtx === ctx && ctx.link.online && Number.isFinite(st?.servo_session?.since)
    && st.servos?.bus === 'taken' && view.operations.registers === true
    && Number.isSafeInteger(draft?.dirty) && draft.dirty > 0 && Number.isFinite(draft.ts)
    && ctx.store.get('frameFresh') === true;
}

async function reviewDraft(ctx) {
  const st = ctx.state();
  const view = maintenanceView(st);
  if (el.reviewPending || !canReviewDraft(ctx, st, view)) return;
  const button = el.draftReviewBtn;
  const generation = maintenanceGeneration;
  const { since } = st.servo_session;
  const { ts, dirty } = st.servos.draft;
  const current = () => {
    const latest = ctx.state();
    const valid = generation === maintenanceGeneration && button === el.draftReviewBtn
      && canReviewDraft(ctx, latest, maintenanceView(latest)) && latest.servo_session.since === since
      && latest.servos.draft.ts === ts && latest.servos.draft.dirty === dirty;
    if (!valid && button === el.draftReviewBtn) toast('维护会话或标定草稿已变化，请重新查看差异。', 'warn');
    return valid;
  };

  el.reviewPending = true;
  button.disabled = true;
  try {
    const dry = await ctx.run('servo.commit_draft', { dry_run: true });
    if (!current()) return;
    const entries = Object.entries(dry?.diff || {});
    if (dry?.ok !== true || dry.dry_run !== true || !entries.length || dry.changed !== entries.length) {
      toast('设备未返回可确认的标定差异。请刷新舵机状态。', 'warn');
      return;
    }
    const labels = { offset: '零位偏移', min: '最小限位', max: '最大限位', direction: '方向记录', phase: '相位记录', centered: '中位记录' };
    const rows = [];
    for (const [id, change] of entries) {
      const joint = view.joints.find(j => String(j.id) === id);
      if (!joint || !change?.before || !change.after) {
        toast('标定差异与当前舵机列表不匹配，请重新读取。', 'warn');
        return;
      }
      const keys = new Set([...Object.keys(change.before), ...Object.keys(change.after)]);
      const differences = [...keys].filter(k => change.before[k] !== change.after[k]).map(k =>
        `${labels[k] || k}：${change.before[k] ?? '—'} → ${change.after[k] ?? '—'}`);
      if (!differences.length) { toast('设备返回了空白差异，请重新读取。', 'warn'); return; }
      rows.push(h('tr', {}, h('td.mono', id), h('td', differences.join('，'))));
    }
    const ok = await ctx.confirm({
      title: '查看标定差异',
      body: h('div.stack', {},
        h('table.table', {}, h('thead', {}, h('tr', {}, h('th', '舵机 ID'), h('th', '主控标定档 → 当前草稿'))), h('tbody', {}, ...rows)),
        h('div.note.note-warn', {}, '确认后会保存主控标定档，并重写整份草稿中列有零位偏移或限位的舵机寄存器，包括值相同的项目。已经完成中位校准的舵机无需再执行中位校准。')),
      okText: '确认保存并写入', danger: true, wide: true,
    });
    if (!ok || !current()) return;
    const latest = await ctx.run('servo.commit_draft', { dry_run: true });
    if (!current()) return;
    if (latest?.ok !== true || latest.dry_run !== true || latest.changed !== dry.changed
        || JSON.stringify(latest.diff) !== JSON.stringify(dry.diff)) {
      toast('设备端的标定差异已变化，请重新查看。', 'warn');
      return;
    }
    const result = await ctx.run('servo.commit_draft', {});
    if (button === el.draftReviewBtn) {
      if (result?.ok === true) toast('舵机标定档已保存', 'ok');
      else toast('设备未确认保存，请先核对标定档。', 'warn');
    }
  } catch { /* ctx.run reports the device error. */ }
  finally {
    if (button === el.draftReviewBtn) {
      el.reviewPending = false;
      button.disabled = false;
    }
  }
}

/* ---------------------------------------------------------------- 舵机控制卡 */
function buildTable(ctx, items, view = maintenanceView(ctx.state())) {
  const byId = new Map(items.map(item => [item.id, item]));
  el.board.replaceChildren();
  for (const [group, joints] of jointGroups(view.joints)) {
    const cards = h('div.srv-card-grid');
    for (const joint of joints) cards.append(servoCard(ctx, joint, byId.get(joint.id), view));
    el.board.append(h('section.srv-group-card', {},
      h('div.srv-group-title', {}, h('span', group), h('span.ids', joints.map(joint => joint.id).join(' · '))), cards));
  }
}

function servoCard(ctx, joint, it, view) {
  const id = joint.id;
  const card = h('article.srv-card', { dataset: { id: String(id) } },
    h('div.srv-card-top', {},
      h('div', {},
        h('div.srv-card-name', {}, h('span.srv-card-id', `#${id}`), h('span', joint.label || joint.name)),
        h('div.srv-card-key', {}, joint.label ? joint.name : '')),
      h('div.srv-card-reading', {},
        h('span.label', view.position?.unit ? '当前位置（' + view.position.unit + '）' : '当前位置'), h('span.pos', it?.pos ?? DASH))),
    servoSlider(id, it, view),
    h('div.srv-card-bottom', {},
      cell('temp', it ? `${fmt.f1(it.temp)}°C` : DASH, '温度'),
      h('span.torque-cell', { 'data-label': get(ctx.state(), 'servos.source') === 'robotd' ? '调试保持' : '保持' }, torqueSwitch(id, it)),
      h('span.center-cell', { 'data-label': '中位校准' }, btn('设中位', {
        size: 'sm', disabled: !session(ctx),
        onClick: (e) => { e?.stopPropagation?.(); centerServos(ctx, [id]); },
      })),
      h('span.direction-cell', { 'data-label': '软件方向' }, btn('配置方向', {
        size: 'sm', disabled: !ctx.link?.online,
        onClick: (e) => { e?.stopPropagation?.(); configureDirection(ctx, id); },
      }))));
  card.addEventListener('click', () => focusJoint(id, false));
  card.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); focusJoint(id, false); } });
  card.tabIndex = 0;
  if (expanded === id) card.append(detailRow(ctx, id));
  return card;
}

function cell(name, value, label = '') {
  return h('span.cell', { class: name, 'data-label': label }, value);
}

let protocolBusy = false;
async function configureProtocol(ctx) {
  if (protocolBusy) return;
  protocolBusy = true;
  try {
    const status = await ctx.cmd('servo.protocol', { action: 'status' }, { timeout: 15000 });
    const offline = status?.daemon_running === false && status?.runtime === null
      && status?.pending_start === true && status?.pending_restart === false;
    const options = status?.options;
    if (status?.schema !== 'zelux.servo-protocol/v1' || !Array.isArray(options) || !options.length
        || !options.every(o => typeof o?.value === 'string' && o.value && typeof o.label === 'string' && o.label)
        || new Set(options.map(o => o.value)).size !== options.length
        || !options.some(o => o.value === status.saved) || (!offline && !options.some(o => o.value === status.runtime))) {
      throw new Error('请更新配套 Agent 和 robotd API46；不能推测当前协议');
    }
    if (status.pending_restart) {
      await restartProtocol(ctx, status);
      return;
    }
    const disabled = o => typeof o.disabled === 'boolean'
      ? o.disabled : status.requires_feetech === true && o.value !== 'feetech-sts';
    const select = h('select', { 'aria-label': '舵机总线协议' },
      ...options.map(o => h('option', { value: o.value, disabled: disabled(o), title: o.reason || '' }, o.label)));
    select.value = status.saved;
    const confirmed = await ctx.confirm({ title: '舵机总线协议', okText: '确认保存协议', danger: true,
      body: h('div.stack-8', {},
        h('div', {}, offline ? `robotd 未运行；已保存：${status.saved}（下次启动生效）`
          : `运行中：${status.runtime}；已保存：${status.saved}${status.pending_restart ? '（待重启）' : ''}`),
        h('label', {}, '协议 ', select),
        h('div.note', {}, '整条舵机总线共用协议，不是逐颗设置。仅修改 robotd 软件配置，不更改舵机固件、ID、波特率、中位或方向。'),
        h('div.note', {}, status.requires_feetech ? '当前 HD1910 策略或 qingmu-a1/b1 IMU 要求飞特协议，不能单独切换为 Dynamixel。' : 'Dynamixel 运行后端可选，但 Studio 寄存器维护目前仅支持飞特 STS。'),
        h('div.note', {}, offline ? '当前为离线配置：保存不启动 robotd、不探测串口、不发送舵机指令。完整硬件配置确认后，下次启动服务时加载。'
          : '先退出驾驶、卸力并交还维护总线。保存不在线切换、不自动重启；保存后可单独确认“安全重启 robotd”，也可稍后重新打开此窗口操作。')) });
    if (!confirmed || select.value === status.saved || !options.some(o => o.value === select.value && !disabled(o))) return;
    const result = await ctx.run('servo.protocol', { action: 'save', protocol: select.value,
      expected: status.saved, confirmed: true }, { timeout: 15000 });
    if (result.daemon_running === false && result.pending_start === true) {
      toast('协议已保存；robotd 未运行，下次启动生效。未启动服务、未发送舵机指令', 'ok', 8000);
      return;
    }
    toast(result.pending_restart ? '协议已保存，当前总线未切换；需断舵机电源后安全重启验证' : '协议已保存并与运行配置一致', 'ok', 7000);
    if (result.pending_restart) await restartProtocol(ctx, result);
  } catch (error) { toastError(error); }
  finally { protocolBusy = false; }
}

async function restartProtocol(ctx, status) {
  if (status.restart_supported !== true || !status.instance_id) {
    throw new Error('配置已保存，但安全重启接口不可用；请更新配套 Agent 和 robotd API46');
  }
  const confirmed = await ctx.confirm({ title: '舵机协议 · 待重启生效',
    okText: '安全重启 robotd', danger: true,
    message: `运行中：${status.runtime}；已保存：${status.saved}。\n\n仅重启 robotd 服务，不重启主控，不自动初始化或驾驶。\n请先退出驾驶、交还维护总线并点击卸力；固定支撑机器人，然后断开舵机电源。\n\n确认已完成上述准备后继续。重启会同时加载其他已保存的 robotd 配置。` });
  if (!confirmed) return;
  const current = await ctx.cmd('servo.protocol', { action: 'status' }, { timeout: 8000 });
  if (current.instance_id !== status.instance_id || current.saved !== status.saved || !current.pending_restart) {
    throw new Error('协议或 robotd 进程已变化，请重新打开协议窗口核对');
  }
  const result = await ctx.run('servo.protocol', { action: 'restart', expected: status.saved,
    instance_id: status.instance_id, confirmed: true, supported: true }, { timeout: 8000 });
  if (result.restart_requested !== true) throw new Error('robotd 未确认重启请求，请刷新状态，勿重复提交');
  toast('已请求重启 robotd，正在等待新进程并核对协议…', 'warn', 7000);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    let next;
    try { next = await ctx.cmd('servo.protocol', { action: 'status' }, { timeout: 2000 }); }
    catch { continue; }
    if (next.schema !== 'zelux.servo-protocol/v1' || !next.instance_id || next.instance_id === status.instance_id) continue;
    if (next.runtime !== status.saved || next.saved !== status.saved || next.pending_restart !== false) {
      throw new Error('robotd 已重启，但协议与确认值不一致，请保持舵机断电并检查配置');
    }
    toast(`robotd 已重启，协议已生效：${next.runtime}；尚未进行硬件通讯或运动验收`, 'ok', 8000);
    return;
  }
  throw new Error('尚未确认 robotd 新进程和协议生效，请保持舵机断电并检查服务状态；勿重复重启');
}

const directionJobs = new Set();
let directionRestarting = false;

async function configureDirection(ctx, id) {
  if (directionJobs.has(id)) return;
  directionJobs.add(id);
  try {
    const status = await ctx.cmd('servo.direction', { action: 'status' }, { timeout: 8000 });
    const index = status?.ids?.indexOf(id);
    if (status?.schema !== 'zelux.servo-directions/v1' || index == null || index < 0
        || ![-1, 1].includes(status.saved?.[index]) || ![-1, 1].includes(status.runtime?.[index])) {
      toast('robotd 未提供完整的软件方向配置，请更新配套版本', 'warn'); return;
    }
    const label = value => value === -1 ? '反向（−1）' : '正向（+1）';
    const direction = h('select', { 'aria-label': id + ' 号舵机软件方向' },
      h('option', { value: '1' }, '正向（+1）'), h('option', { value: '-1' }, '反向（−1）'));
    direction.value = String(status.saved[index]);
    const ok = await ctx.confirm({
      title: id + ' 号 · ' + (maintenanceView(ctx.state()).joints.find(joint => joint.id === id)?.name || '') + '软件方向',
      body: h('div.stack-8', {},
        h('div', {}, '当前生效：' + label(status.runtime[index]) + '；已保存：' + label(status.saved[index])),
        h('label', {}, '软件方向 ', direction),
        h('div.note', {}, '统一影响 robotd 的关节反馈、控制换算与 Studio 三维显示。不会写舵机相位寄存器，也不改变中位。保存后需安全重启；不要仅为视觉效果随意修改腿部方向。'),
        h('div', {}, status.pending_restart ? '存在已保存但尚未生效的方向。关闭此窗口后，可点页顶“应用软件方向”。' : '方向配置已生效。')),
      okText: '保存方向', danger: true,
    });
    if (!ok) return;
    const result = await ctx.run('servo.direction', {
      action: 'save', id, direction: Number(direction.value), expected: status.saved, confirmed: true,
    }, { timeout: 8000 });
    toast(result.pending_restart ? '软件方向已保存，待安全重启 robotd；请点页顶“应用软件方向”' : '软件方向已保存并与运行配置一致', 'ok');
  } catch (error) { toastError(error); }
  finally { directionJobs.delete(id); }
}

async function applySavedDirections(ctx) {
  try {
    const status = await ctx.cmd('servo.direction', { action: 'status' }, { timeout: 8000 });
    if (status?.schema !== 'zelux.servo-directions/v1' || !status.pending_restart) {
      toast('没有待应用的软件方向配置；可在各舵机卡片点击“配置方向”', 'warn'); return;
    }
    await restartDirections(ctx, status.saved, status.leg_mapping?.saved);
  } catch (error) { toastError(error); }
}

async function restartDirections(ctx, expected, expectedMapping) {
  if (directionRestarting) return;
  directionRestarting = true;
  try {
    const ok = await ctx.confirm({
      title: '重启 robotd 应用软件配置',
      body: h('div', {}, '请固定支撑机器人并停止运动。将退出舵机维护（如有），然后请求安全重启 robotd。重启可能改变保持状态；启动后的控制和三维反馈将使用新方向。'),
      okText: '退出维护并请求重启', danger: true,
    });
    if (!ok) return;
    if (session(ctx)) await ctx.run('servo.bus', { op: 'release' });
    await ctx.run('servo.direction', { action: 'restart', expected, confirmed: true,
      ...(typeof expectedMapping === 'boolean' ? { expected_leg_ids_mirrored: expectedMapping } : {}),
    }, { timeout: 8000 });
    toast('已请求重启 robotd；等待连接恢复后重新打开“配置方向”核对生效状态', 'ok');
  } catch (error) { toastError(error); }
  finally { directionRestarting = false; }
}

async function mirrorLegs(ctx) {
  if (directionRestarting) return;
  directionRestarting = true;
  try {
    const status = await ctx.cmd('servo.direction', { action: 'status' }, { timeout: 8000 });
    const mapping = status?.leg_mapping;
    if (typeof mapping?.runtime !== 'boolean' || typeof mapping?.saved !== 'boolean'
        || !Array.isArray(status.saved) || !status.saved.length || !status.instance_id) {
      toast('robotd 尚不支持整条软件的左右腿映射，请先更新配套程序', 'warn'); return;
    }
    if (status.pending_restart) {
      toast('已有待应用的软件配置，请先核对并应用，再镜像左右腿', 'warn'); return;
    }
    const target = !mapping.runtime;
    const ok = await ctx.confirm({
      title: target ? '镜像左右腿 ID 映射' : '恢复默认左右腿 ID 映射',
      body: h('div.stack-8', {},
        h('div', {}, `切换后：左腿 ${target ? '10–14' : '20–24'}，右腿 ${target ? '20–24' : '10–14'}；头颈不变。`),
        h('div.note', {}, '将影响初始化、策略行走、调试姿势与三维显示。不会改硬件 ID，也不会交换物理舵机的中位备份、限位或方向。'),
        h('div', {}, '请先固定支撑机器人并准备现场急停。确认后将交还维护总线、退出驾驶并卸力，待确认后保存配置并安全重启 robotd。重启后需重新初始化，不会自动驾驶。')),
      okText: '卸力并切换映射', danger: true,
    });
    if (!ok || pageCtx !== ctx) return;
    maintenanceGeneration += 1;
    sliderQueue.clear();
    if (session(ctx)) await ctx.run('servo.bus', { op: 'release' });
    await ctx.run('relax', {}, { timeout: 8000 });
    let safe = false;
    let blockedReason = '';
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (pageCtx !== ctx) return;
      const current = await ctx.cmd('servo.direction', { action: 'status' }, { timeout: 8000 });
      if (current.instance_id !== status.instance_id) throw new Error('robotd 已重启，请刷新后重新确认映射');
      if (current.mapping_change_safe === true) { safe = true; break; }
      blockedReason = current.mapping_change_reason || '未收到完整的安全确认，请检查配套 robotd 版本';
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    if (!safe) throw new Error(`未保存映射：${blockedReason}；请检查状态后重试`);
    await ctx.run('servo.direction', { action: 'mirror_legs', mirrored: target,
      expected_mirrored: mapping.saved, expected: status.saved, confirmed: true }, { timeout: 8000 });
    if (pageCtx !== ctx) return;
    await ctx.run('servo.direction', { action: 'restart', expected: status.saved,
      expected_leg_ids_mirrored: target, confirmed: true }, { timeout: 8000 });
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (pageCtx !== ctx) return;
      await new Promise(resolve => setTimeout(resolve, 300));
      try {
        const current = await ctx.cmd('servo.direction', { action: 'status' }, { timeout: 3000 });
        if (current.instance_id !== status.instance_id && current.leg_mapping?.runtime === target
            && current.pending_restart === false) {
          toast('已确认新进程加载左右腿映射；保持卸力，请核对关节后重新初始化', 'ok');
          return;
        }
      } catch { /* Restart temporarily removes the socket; success requires a new process. */ }
    }
    toast('已提交映射切换，但尚未确认新进程生效。请刷新核对，不要重复切换或启动驾驶', 'warn');
  } catch (error) { toastError(error); }
  finally { directionRestarting = false; }
}

function sendSliderGoal(id, value, force = false) {
  let job = sliderQueue.get(id);
  if (!job) {
    job = { pending: null, running: false, generation: maintenanceGeneration, ctx: pageCtx };
    sliderQueue.set(id, job);
  }
  job.pending = Number(value);
  if (job.running) return;
  job.running = true;
  const pump = async () => {
    while (job.pending != null && job.generation === maintenanceGeneration) {
      const delay = Math.max(0, 50 - (performance.now() - (sliderLastSent.get(id) || 0)));
      if (delay) await new Promise((resolve) => window.setTimeout(resolve, delay));
      if (job.generation !== maintenanceGeneration) break;
      const pos = job.pending;
      job.pending = null;
      sliderLastSent.set(id, performance.now());
      try { await job.ctx.run('servo.goal', { id, pos }, { timeout: 3000 }); }
      catch { job.pending = null; break; }
    }
    job.running = false;
  };
  void pump();
}

function servoSlider(id, it, view) {
  const torqueOn = it?.torque === true;
  if (!view.position || !view.operations.single_goal) return h('div.slider-cell', {}, '无位置控制');
  const range = view.position;
  const input = h('input.srv-slider', {
    type: 'range', min: range.min, max: range.max, step: range.step,
    value: String(it?.pos ?? range.min),
    disabled: !session(pageCtx) || !torqueOn,
    'aria-label': `${id} 号目标位置`,
    title: torqueOn ? '拖动控制目标位置；每 50 ms 最多发送一次' : '先打开这颗舵机的保持，再拖动',
  });
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('pointerdown', (e) => { e.stopPropagation(); sliderDragging.add(id); });
  input.addEventListener('input', (e) => {
    e.stopPropagation();
    sliderDragging.add(id);
    sendSliderGoal(id, e.target.value, false);
    const card = e.target.closest('.srv-card');
    const pos = card?.querySelector('.pos');
    if (pos) pos.textContent = e.target.value;
    // 拖动时先按目标值预览 3D；后端 50 Hz 回读一到就会用真实位置校正。
    const pose = view.model && duck?.pose;
    const index = JOINTS.findIndex((joint) => joint.id === id);
    if (pose && index >= 0) {
      pose[index] = Number(e.target.value);
      duck.setPose(pose, true);
    }
  });
  const done = (e) => {
    e.stopPropagation();
    sendSliderGoal(id, e.target.value, true);
    window.setTimeout(() => sliderDragging.delete(id), 600);
  };
  input.addEventListener('change', done);
  return h('div.slider-cell', { 'data-label': '目标位置（拖动）' }, input);
}

function torqueSwitch(id, it) {
  const on = it?.torque === true;
  const sw = h('button', {
    class: 'switch',
    type: 'button',
    role: 'switch',
    'aria-checked': on ? 'true' : 'false',
    'aria-label': `${id} 号扭矩开关`,
    title: '通过主控维护会话显式切换扭矩；加力前会先建立当前位置保持目标。',
    disabled: !session(pageCtx),
  });
  sw.addEventListener('click', (e) => {
    e.stopPropagation();
    const next = sw.getAttribute('aria-checked') !== 'true';
    if (!session(pageCtx)) { toast('先接管总线才能改扭矩', 'warn'); return; }
    pageCtx.run('servo.torque', { on: next, ids: [id] }).then(() => {
      sw.setAttribute('aria-checked', next ? 'true' : 'false');
    }).catch(() => {});
  });
  return sw;
}

function updateRows(items, draft, sess, view) {
  const capabilities = view.operations;
  const canWrite = Boolean(sess && pageCtx.link?.online);
  const byId = new Map(items.map((it) => [Number(it.id), it]));
  for (const card of el.board.querySelectorAll('.srv-card')) {
    const id = Number(card.dataset.id);
    const it = byId.get(id);
    const set = (cls, v) => {
      const n = card.querySelector(`.${cls}`);
      if (n && n.textContent !== String(v)) n.textContent = String(v);
    };
    if (!sliderDragging.has(id)) {
      set('pos', it?.pos ?? DASH);
      const slider = card.querySelector('.srv-slider');
      if (slider && it?.pos != null) slider.value = String(it.pos);
    }
    const temp = it ? it.temp : null;
    set('temp', temp == null ? DASH : `${fmt.f1(temp)}°C`);
    card.querySelector('.temp')?.classList.toggle('hot', typeof temp === 'number' && temp >= 65);
    card.classList.toggle('is-off', !it || it.torque !== true);
    const sw = card.querySelector('.switch');
    if (sw) {
      if (it) sw.setAttribute('aria-checked', it.torque === true ? 'true' : 'false');
      sw.disabled = !canWrite || !capabilities.torque;
    }
    const slider = card.querySelector('.srv-slider');
    if (slider) slider.disabled = !canWrite || !it || it.torque !== true || !capabilities.single_goal;
    const centerBtn = card.querySelector('.center-cell button');
    if (centerBtn) centerBtn.disabled = !canWrite || !capabilities.center;
    const directionBtn = card.querySelector('.direction-cell button');
    if (directionBtn) directionBtn.disabled = !pageCtx.link?.online || !(sess ? capabilities.direction : el.directionSupport?.ids.includes(id));
  }
  const det = el.board.querySelector('.srv-detail');
  if (det && expanded != null) updateDetail(det, expanded);
}

/* ---------------------------------------------------------------- 详情 */
function detailRow(ctx, id) {
  const draft = get(ctx.state(), 'servos.draft', {}) || {};
  const rec = readCache.get(id);
  const box = h('div.srv-detail', { dataset: { id: String(id) } });

  const val = (key) => rec?.[key] ?? null;
  const offset = val('offset') ?? get(draft, `items.${id}.offset`);
  const direction = (get(ctx.state(), 'servos.items', []) || []).find(item => Number(item.id) === id)?.model_direction;
  const min = get(draft, `items.${id}.min`) ?? val('min');
  const max = get(draft, `items.${id}.max`) ?? val('max');
  const p = val('p_run') ?? val('p') ?? val('pos_p') ?? val('kp');
  const d = val('d_run') ?? val('d') ?? val('pos_d') ?? val('kd');
  const torqueLimit = val('torque_limit');
  const phase = val('phase');

  const { operations } = maintenanceView(ctx.state());
  const writable = Boolean(ctx.link?.online && session(ctx));
  const trimBox = h('div.row', { style: { gap: '4px', marginTop: '6px' } },
    btn('−10', { size: 'sm', onClick: () => trim(id, -10) }),
    btn('−1', { size: 'sm', onClick: () => trim(id, -1) }),
    btn('+1', { size: 'sm', onClick: () => trim(id, 1) }),
    btn('+10', { size: 'sm', onClick: () => trim(id, 10) }));

  box.append(
    h('div', {},
      h('div.subhead', '零位标定'),
      h('div.kv', {}, h('span.kv-k', '零位偏移'), h('span.kv-v.mono', offset === undefined || offset === null ? DASH : String(offset))),
      h('div.kv', {}, h('span.kv-k', '软件方向'), h('span.kv-v', direction === undefined || direction === null ? DASH : (Number(direction) < 0 ? '反向（−1）' : '正向（+1）'))),
      h('div.kv', {}, h('span.kv-k', '相位寄存器'), h('span.kv-v.mono', phase == null ? DASH : `${phase}（保持固件速度位）`)),
      h('div.kv', {}, h('span.kv-k', '限位'), h('span.kv-v.mono', `${min ?? DASH} – ${max ?? DASH}`)),
      writable && operations.trim ? trimBox : null),
    h('div', {},
      h('div.subhead', '运行参数'),
      h('div.kv', {}, h('span.kv-k', '位置环 P'), h('span.kv-v.mono', p == null ? DASH : fmt.int(p))),
      h('div.kv', {}, h('span.kv-k', '位置环 D'), h('span.kv-v.mono', d == null ? DASH : fmt.int(d))),
      h('div.kv', {}, h('span.kv-k', '转矩限制'), h('span.kv-v.mono', torqueLimit == null ? DASH : fmt.int(torqueLimit))),
      h('div.hint-line', { style: { marginTop: '6px' } },
        p == null && d == null ? '单颗读取后显示运行参数。' : '')),
    h('div.stack-8', {},
      h('div.subhead', '高级操作'),
      btn('设为中位', { kind: 'primary', disabled: !writable || !operations.center, onClick: () => centerServos(ctx, [id]) }),
      btn('编辑寄存器', { kind: 'outline', icon: 'settings', disabled: !writable || !operations.registers, onClick: () => openRegs(ctx, id) }),
      btn(session(ctx) ? '读取当前舵机' : '接管后读取', {
        size: 'sm',
        disabled: !writable || !operations.read,
        onClick: () => readOne(ctx, id),
      })));

  if (writable && operations.read && !readCache.has(id)) readOne(ctx, id);
  return box;
}

function updateDetail(box, id) {
  const d = get(pageCtx.state(), 'servos.draft', {}) || {};
  const nodes = box.querySelectorAll('.kv-v');
  if (nodes.length >= 4) {
    const offset = get(d, `items.${id}.offset`);
    const direction = (get(pageCtx.state(), 'servos.items', []) || []).find(item => Number(item.id) === id)?.model_direction;
    const min = get(d, `items.${id}.min`);
    const max = get(d, `items.${id}.max`);
    if (offset !== undefined) nodes[0].textContent = String(offset);
    nodes[1].textContent = [-1, 1].includes(direction) ? (direction < 0 ? '反向（−1）' : '正向（+1）') : DASH;
    if (min !== undefined || max !== undefined) nodes[3].textContent = `${min ?? DASH} – ${max ?? DASH}`;
  }
}

async function readOne(ctx, id) {
  if (!session(ctx)) return;
  const generation = maintenanceGeneration;
  try {
    const res = await ctx.cmd('servo.read', { id }, { timeout: 6000 });
    if (generation !== maintenanceGeneration) return;
    const rec = res?.servo || res || {};
    readCache.set(id, rec);
    if (expanded === id) {
      const old = el.board.querySelector('.srv-detail');
      if (old) old.replaceWith(detailRow(ctx, id));
    }
  } catch (err) {
    if (generation === maintenanceGeneration) toastError(err);
  }
}

async function readAll() {
  const ctx = pageCtx;
  if (!session(ctx)) { toast('先接管总线', 'warn'); return; }
  const view = maintenanceView(ctx.state());
  if (!view.operations.read) return;
  const ids = view.joints.map(joint => joint.id);
  const generation = maintenanceGeneration;
  let ok = 0;
  for (const id of ids) {
    if (generation !== maintenanceGeneration) return;
    try {
      const res = await ctx.cmd('servo.read', { id }, { timeout: 4000 });
      if (generation !== maintenanceGeneration) return;
      readCache.set(id, res?.servo || res || {});
      ok += 1;
    } catch { /* 单颗失败不打断 */ }
  }
  toast(`读到 ${ok}/${ids.length} 颗`, ok === ids.length ? 'ok' : 'warn');
}

async function trim(id, delta) {
  try {
    const res = await pageCtx.run('servo.trim', { id, delta });
    toast(`${id} 号零位偏移 → ${res?.offset ?? '—'}`, 'ok', 2200);
    readCache.delete(id);
  } catch { /* 已提示 */ }
}

/* ---------------------------------------------------------------- 寄存器弹窗 */
async function openRegs(ctx, id) {
  if (!session(ctx)) { toast('先接管总线才能写寄存器', 'warn'); return; }
  const regSelect = h('select.select', { 'aria-label': '寄存器' },
    ...REGS.map(([num, name]) => h('option', { value: String(num) }, `${num} · ${name}`)),
    h('option', { value: 'custom' }, '其它（手填寄存器号）'));
  const regCustom = h('input.input.mono', { type: 'number', min: '0', max: '255', placeholder: '寄存器号', value: '' });
  regCustom.hidden = true;
  const valueInput = h('input.input.mono', { type: 'number', min: '0', max: '65535', placeholder: '值（0–65535）' });
  const eeprom = h('input', { type: 'checkbox', id: 'eeprom' });
  const dangerBox = h('div.danger-text');
  dangerBox.hidden = true;

  const currentReg = () => (regSelect.value === 'custom' ? Number(regCustom.value) : Number(regSelect.value));
  const syncDanger = () => {
    const reg = currentReg();
    const text = DANGER[reg];
    dangerBox.hidden = !text;
    if (text) dangerBox.textContent = `寄存器 ${reg} 是危险寄存器：${text}`;
  };
  regSelect.addEventListener('change', () => {
    regCustom.hidden = regSelect.value !== 'custom';
    syncDanger();
  });
  regCustom.addEventListener('input', syncDanger);
  syncDanger();

  const body = h('div.stack', {},
    h('div.reg-form', {},
      h('label.field.full', {}, h('span.field-label', '寄存器'), regSelect, regCustom),
      h('label.field.full', {}, h('span.field-label', '新值'), valueInput),
      h('label.row.full', { style: { gap: '8px' } }, eeprom,
        h('span', {}, '写 EEPROM（掉电保存）—— 改错会一直错，直到再用寄存器改回来'))),
    dangerBox,
    h('div.note', {}, icon('info', 15),
      h('div', {}, '这里修改的是真实硬件寄存器。零位请使用页面上的微调或“中位校准”，不要直接改偏移寄存器。')));

  const ok = await ctx.confirm({
    title: `改 ${id} 号舵机寄存器`,
    sub: '写之前确认 ID 和寄存器号都对',
    body,
    okText: '写入',
    danger: true,
  });
  if (!ok) return;

  const reg = currentReg();
  const value = Number(valueInput.value);
  if (!Number.isFinite(reg) || reg < 0 || reg > 255) { toast('寄存器号填 0–255', 'warn'); return; }
  if (!Number.isFinite(value) || valueInput.value === '') { toast('值不能空', 'warn'); return; }

  if (DANGER[reg]) {
    const sure = await ctx.confirm({
      title: '危险寄存器，二次确认',
      body: h('div.stack-8', {},
        h('div.danger-text', {}, `寄存器 ${reg}：${DANGER[reg]}`),
        h('div', {}, `确认把 ${id} 号舵机的寄存器 ${reg} 写成 ${value}？`)),
      okText: '我知道后果，写入',
      danger: true,
    });
    if (!sure) return;
  }

  try {
    const args = { id, reg, value, eeprom: eeprom.checked };
    if (DANGER[reg]) args.confirm = true;
    await ctx.run('servo.write', args);
    readCache.delete(id);
    toast(`${id} 号寄存器 ${reg} ← ${value}`, 'ok');
    if (expanded === id) {
      const old = el.board.querySelector('.srv-detail');
      if (old) old.replaceWith(detailRow(ctx, id));
    }
  } catch { /* 已提示 */ }
}

/* ---------------------------------------------------------------- 联动 */
function focusJoint(id, toggle = true) {
  if (!maintenanceView(pageCtx.state()).joints.some(joint => joint.id === id)) return;
  expanded = toggle && expanded === id ? null : id;
  const view = maintenanceView(pageCtx.state());
  const items = get(pageCtx.state(), 'servos.items', []) || [];
  buildTable(pageCtx, items, view);
  updateRows(items, get(pageCtx.state(), 'servos.draft', {}) || {}, session(pageCtx), view);
  duck?.setHighlight(expanded);
  if (expanded != null) {
    const card = el.board.querySelector(`.srv-card[data-id="${expanded}"]`);
    card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}
