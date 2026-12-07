/* Board is detected by the server. Only HAT and connector selections are editable. */
import { h, btn, card, toast } from './ui.js';

export function createHardwarePanel(ctx, { section = 'hats', onState = () => {} } = {}) {
  const fanMode = section === 'fan';
  let disposed = false, state = null, fans = [], busy = false, readError = '', blocked = {}, refreshSequence = 0;
  const board = h('div.hint-line', {}, '正在自动检测主控…');
  const mountedHat = h('div.hint-line', {}, '尚未挂载 HAT');
  const mapping = h('pre.diag-pre', {});
  const connectorInfo = h('div.hint-line', { 'aria-label': '接口能力与接线' });
  const connectorInventory = h('div', { 'aria-label': 'HAT 全部接口' });
  const note = h('div.hint-line', {}, '主控由代码识别，不支持手选型号。');
  const brand = h('select', { 'aria-label': 'HAT 品牌' });
  const model = h('select', { 'aria-label': 'HAT 型号' });
  const hatName = h('input.input', { 'aria-label': 'HAT 显示名称', value: 'D1 HAT', maxlength: '64' });
  const connector = h('select', { 'aria-label': 'HAT 接口' }, h('option', { value: 'J7' }, 'J7 · PWM + 可选 FG'));
  connector.value = 'J7';
  const device = h('select', { 'aria-label': '关联风扇' });
  const id = h('input.input', { 'aria-label': '新风扇 ID', value: 'hat-fan-1', maxlength: '64' });
  const name = h('input.input', { 'aria-label': '新风扇名称', value: 'J7 风扇', maxlength: '64' });
  const polarity = h('select', { 'aria-label': 'J7 PWM 极性' },
    h('option', { value: '' }, '请选择已确认的 PWM 极性'),
    h('option', { value: 'false' }, '正向：占空比越大转速越高'),
    h('option', { value: 'true' }, '反向：占空比越小转速越高'));
  const period = h('input.input', { type: 'number', 'aria-label': 'J7 周期 ns', value: '40000', min: '1000', max: '10000000' });
  const pulses = h('input.input', { type: 'number', 'aria-label': 'J7 每转脉冲', value: '2', min: '1', max: '16' });
  const tach = h('input', { type: 'checkbox', 'aria-label': '使用 J7 FG 测速' });
  const electrical = h('input', { type: 'checkbox', 'aria-label': '已核实 D1 和 J7 电气连接' });
  const field = (label, input) => h('label.fan-field', {}, h('span', label), input);
  const refreshBtn = btn('刷新硬件状态', { onClick: refresh });
  const addHatBtn = btn('预览并添加 HAT', { onClick: () => work(async () => {
    if (!model.value) throw new Error('请选择 D1 型号');
    const topology = { schema: 'zelux.hardware-topology/v1', hats: [{ id: 'hat-1', profile_id: model.value,
      name: hatName.value.trim(),
      upstream: { board_header: 'main-40pin', wiring: 'standard' } }], bindings: [] };
    const preparesSpeaker = state?.board?.id === 'orangepi-zero3w' && selectedProfile()?.speaker;
    await commit({ topology }, '确认实际 PCB 是 D1，且标准插接方向正确？' +
      (preparesSpeaker ? '支持自动部署的系统会准备扬声器驱动，可能需要重启主控。' : ''));
  }) });
  const removeHatBtn = btn('预览并移除 HAT', { onClick: () => work(async () => {
    await commit({ topology: { schema: 'zelux.hardware-topology/v1', hats: [], bindings: [] } },
      '移除 HAT 及绑定？已有风扇必须先禁用并确认散热保障；不会自动删除风扇实例。');
  }) });
  const renameHatBtn = btn('预览并修改 HAT 名称', { onClick: () => work(async () => {
    const topology = { ...state.topology, hats: state.topology.hats.map(hat => ({ ...hat, name: hatName.value.trim() })) };
    await commit({ topology, electrical_confirmed: !!topology.bindings?.length }, '确认修改显示名称并保留已有接线及电气确认？稳定 ID 和接线不会改变。');
  }) });
  const bindBtn = btn('预览并绑定 J7', { kind: 'primary', onClick: () => work(async () => {
    const request = bindingRequest();
    await commit(request, '确认绑定 J7？新风扇仅保存为禁用状态，之后需在风扇页显式启用。原有风扇仅允许接线一致的关联。');
  }) });
  const unbindBtn = btn('预览并解绑 J7', { onClick: () => work(async () => {
    await commit({ topology: { ...state.topology, bindings: [] } }, '解绑前必须先禁用对应风扇并确认有足够散热。继续？');
  }) });
  const overlayBtn = btn('预览 J7 设备树配置', { onClick: () => work(async () => {
    const topology = bindingRequest(true).topology;
    const deviceId = topology.bindings[0].device_id;
    const preview = await ctx.cmd('hardware.op', { op: 'pwm_preview', topology, device_id: deviceId });
    if (disposed) return;
    mapping.textContent = JSON.stringify(preview, null, 2);
    if (!window.confirm('确认应用上方设备树预览？需要重启时只记录待重启，不会自动重启或启用风扇。')) return;
    const result = await ctx.run('hardware.op', { op: 'pwm_apply', topology, device_id: deviceId,
      token: preview.preview?.token || preview.token, confirm: true });
    if (!disposed) { mapping.textContent = JSON.stringify(result, null, 2); toast('设备树操作已返回，请按结果重启并重新验证。', 'warn'); }
  }) });
  const rollbackBtn = btn('回滚待生效设备树', { onClick: () => work(async () => {
    const topology = bindingRequest(true).topology;
    if (!window.confirm('确认回滚 J7 待生效设备树配置？已运行中的 PWM 不允许在线回滚。')) return;
    const result = await ctx.run('hardware.op', { op: 'pwm_rollback', topology,
      device_id: topology.bindings[0].device_id, confirm: true });
    if (!disposed) mapping.textContent = JSON.stringify(result, null, 2);
  }) });
  const reconcileBtn = btn('只读核对前次操作', { onClick: () => work(async () => {
    await ctx.cmd('hardware.op', { op: 'reconcile' }); await refresh();
  }) });
  const draftBtn = btn('预览保存的迁移草稿', { onClick: () => work(async () => {
    if (!state?.draft) throw new Error('没有保存的草稿');
    await commit({ ...state.draft, electrical_confirmed: electrical.checked === true },
      '确认应用迁移草稿？目标主控映射重新解析，新风扇保持禁用。');
  }) });
  const saveDraftBtn = btn('仅保存草稿（不生效）', { onClick: () => work(async () => {
    if (fanMode) requireFanConnector();
    if (fanMode && !state?.topology?.hats?.length) throw new Error('请先到 HAT 扩展板页面添加并保存 HAT');
    if (!model.value) throw new Error('请选择 HAT 型号');
    const hats = state?.topology?.hats?.length ? state.topology.hats : [{ id: 'hat-1', profile_id: model.value,
      name: hatName.value.trim(), upstream: { board_header: 'main-40pin', wiring: 'standard' } }];
    const deviceId = device.value && device.value !== '__new__' ? device.value : id.value.trim();
    const request = { topology: { schema: 'zelux.hardware-topology/v1', hats, bindings: fanMode ? [{ device_id: deviceId,
      hat_id: hats[0].id, connector: connector.value, usage: 'fan-pwm-with-optional-tach', tach: tach.checked === true }] : [] },
      electrical_confirmed: false };
    if (fanMode && !fans.some(fan => fan.id === deviceId)) request.fan = { name: name.value.trim(),
      active_low: ['true', 'false'].includes(polarity.value) ? polarity.value === 'true' : null,
      period_ns: Number(period.value), pulses_per_rev: Number(pulses.value) };
    await ctx.run('hardware.op', { op: 'save_draft', request });
    if (!disposed) { toast('仅保存草稿，未应用任何硬件配置。', 'ok'); await refresh(); }
  }) });
  const draftOverlayBtn = btn('预览草稿 J7 设备树', { onClick: () => work(async () => {
    const topology = state?.draft?.topology;
    if (!topology?.bindings?.length) throw new Error('草稿没有 J7 绑定');
    const deviceId = topology.bindings[0].device_id;
    const result = await ctx.cmd('hardware.op', { op: 'pwm_preview', topology, device_id: deviceId });
    if (disposed) return;
    mapping.textContent = JSON.stringify(result, null, 2);
    if (window.confirm('确认应用草稿的 J7 设备树预览？不会自动重启或启用输出。')) {
      const applied = await ctx.run('hardware.op', { op: 'pwm_apply', topology, device_id: deviceId,
        token: result.preview?.token || result.token, confirm: true });
      if (!disposed) mapping.textContent = JSON.stringify(applied, null, 2);
    }
  }) });
  const hatControls = h('div.row.wrap', {}, field('HAT 品牌', brand), field('HAT 型号', model), field('HAT 显示名称', hatName), addHatBtn, renameHatBtn, removeHatBtn);
  const fanControls = h('div', {}, mountedHat,
    connectorInfo,
    h('div.fan-instance-fields', {}, field('接口', connector), field('关联已有或新建风扇', device),
      field('新风扇 ID', id), field('新风扇名称', name), field('PWM 极性（新建必选）', polarity),
      field('周期 ns', period), field('每转脉冲数', pulses)),
    h('label.hint-line', {}, tach, '使用 J7.3 FG 测速（可不接）'),
    h('label.hint-line', {}, electrical, '已核实实物 D1、J7 供电/转接电路/逻辑电平及 FG 上拉；J7.2 为 3.3V，不是 5V'),
    h('div.row.wrap', {}, bindBtn, unbindBtn, overlayBtn, rollbackBtn, saveDraftBtn, draftBtn, draftOverlayBtn));
  const root = card({ title: fanMode ? '风扇接口配置' : '主控 / HAT 扩展板',
    sub: fanMode ? '选择已挂载 HAT 的接口；实际引脚由主控档案解析' : '主控自动识别；仅管理扩展板型号和挂载', actions: [refreshBtn] },
    board, note, fanMode ? fanControls : hatControls, !fanMode ? connectorInventory : null,
    !fanMode ? h('div.row.wrap', {}, saveDraftBtn) : null,
    h('div.row.wrap', {}, reconcileBtn), mapping);

  function bindingRequest(forOverlay = false) {
    if (!state?.topology?.hats?.length) throw new Error('请先添加并保存 D1 HAT');
    requireFanConnector();
    const deviceId = device.value && device.value !== '__new__' ? device.value : id.value.trim();
    const topology = { ...state.topology, bindings: [{ device_id: deviceId, hat_id: state.topology.hats[0].id,
      connector: connector.value, usage: 'fan-pwm-with-optional-tach', tach: tach.checked === true }] };
    const request = { topology, electrical_confirmed: electrical.checked === true };
    if (!forOverlay && !fans.some(fan => fan.id === deviceId)) {
      if (!['true', 'false'].includes(polarity.value)) throw new Error('新风扇必须明确选择已确认的 PWM 极性');
      request.fan = { name: name.value.trim(), active_low: polarity.value === 'true',
        period_ns: Number(period.value), pulses_per_rev: Number(pulses.value) };
    }
    return request;
  }
  function selectedProfile() {
    const profileId = state?.topology?.hats?.[0]?.profile_id || model.value;
    return (state?.catalog || []).find(profile => profile.id === profileId);
  }
  function fanConnectorSupported() {
    const ports = selectedProfile()?.connectors;
    // Legacy catalog responses only supported J7. Never infer other ports.
    return ports ? !!ports[connector.value]?.usage?.includes('fan-pwm-with-optional-tach') : connector.value === 'J7';
  }
  function requireFanConnector() {
    if (!fanConnectorSupported()) throw new Error(`${connector.value} 不是已适配 PWM 风扇口，请查看接口用途和待完成项。`);
  }
  function describeConnector(key, port) {
    const pins = Object.entries(port.signals || {}).map(([signal, pin]) =>
      `${key}.${pin.connector_pin} ${signal}${pin.header_pin ? ` → J4.${pin.header_pin}` : ''}${pin.volts != null ? ` ${pin.volts}V` : ''}`).join('；');
    const capability = port.usage?.includes('fan-pwm-with-optional-tach')
      ? 'PWM 风扇绑定已实现；主控映射和运行就绪状态仍须预览核验。'
      : '接线档案已核实；主控总线/GPIO 映射和设备绑定尚未完成，不启用输出。';
    return `${key} · ${(port.usage || []).join(' / ')}\n${pins}\n${port.electrical}\n${capability}`;
  }
  async function commit(request, question) {
    const preview = await ctx.cmd('hardware.op', { op: 'preview', request });
    if (disposed) return;
    mapping.textContent = JSON.stringify(fanMode ? preview.plan : { hats: preview.plan?.topology?.hats }, null, 2);
    if (!window.confirm(question + '\n请先核对页面中的映射预览。')) return;
    await ctx.run('hardware.op', { op: 'apply', token: preview.token, confirm: true });
    if (!disposed) { toast('硬件配置已保存。', 'ok'); await refresh(); }
  }
  async function work(task) {
    if (busy || disposed) return;
    busy = true; paint();
    try { await task(); } catch (err) { if (!disposed) toast(err.message || String(err), 'error'); }
    finally { busy = false; if (!disposed) paint(); }
  }
  function paint() {
    const detected = state?.board || {};
    const ready = ['recognized', 'acceptance_pending'].includes(detected.state) && ctx.link?.online !== false;
    board.textContent = `自动检测主控：${detected.name || '未知'} · ${detected.state || '读取中'} · ${detected.status || 'unknown'}`;
    note.textContent = readError || (fanMode ? state?.binding_error || Object.values(blocked).join('；') : '') || detected.reason
      || (fanMode ? (state?.topology?.hats?.length ? '接口引脚由设备端解析，不填写 Linux GPIO/PWM 编号。' : '请先到左栏 HAT 扩展板页面添加 D1，再返回配置风扇接口。')
        : '这里只管理扩展板型号和挂载；风扇接口请到风扇页面配置。');
    const hasHat = !!state?.topology?.hats?.length;
    const hat = state?.topology?.hats?.[0];
    const profile = (state?.catalog || []).find(profile => profile.id === hat?.profile_id);
    const ports = selectedProfile()?.connectors || {};
    connectorInfo.textContent = ports[connector.value] ? describeConnector(connector.value, ports[connector.value]) : '';
    connectorInventory.replaceChildren(...Object.entries(ports).map(([key, port]) =>
      h('pre.diag-pre', {}, describeConnector(key, port))));
    mountedHat.textContent = hat ? `已挂载 HAT：${hat.name || hat.id} · ${profile?.brand || ''} / ${profile?.model || hat.profile_id}` : '尚未挂载 HAT';
    for (const button of [addHatBtn, renameHatBtn, removeHatBtn, bindBtn, unbindBtn, overlayBtn, rollbackBtn]) button.disabled = busy || !ready || !!state?.pending_operation;
    addHatBtn.disabled ||= hasHat;
    for (const button of [renameHatBtn, removeHatBtn, bindBtn, unbindBtn, overlayBtn, rollbackBtn]) button.disabled ||= !hasHat;
    saveDraftBtn.disabled = busy || !state?.catalog?.length || ctx.link?.online === false;
    if (fanMode) saveDraftBtn.disabled ||= !hasHat;
    if (fanMode && !fanConnectorSupported()) {
      for (const button of [bindBtn, unbindBtn, overlayBtn, rollbackBtn, saveDraftBtn, draftBtn, draftOverlayBtn]) button.disabled = true;
    }
    reconcileBtn.disabled = busy || !state?.pending_operation;
    draftBtn.disabled = busy || !ready || !state?.draft;
    draftOverlayBtn.disabled = draftBtn.disabled;
    refreshBtn.disabled = busy;
  }
  async function refresh() {
    const sequence = ++refreshSequence;
    try {
      const result = await ctx.cmd('hardware.op', { op: 'status' });
      if (disposed || sequence !== refreshSequence) return;
      state = result.hardware;
      if (!state?.board || !state?.topology) throw new Error('设备未返回有效硬件拓扑；请确认已部署配套 Agent 和档案');
      readError = '';
      const brands = [...new Set((state.catalog || []).map(profile => profile.brand))];
      brand.replaceChildren(...brands.map(value => h('option', { value }, value)));
      if (brands.length) brand.value = brands[0];
      model.replaceChildren(...(state.catalog || []).filter(profile => profile.brand === brand.value)
        .map(profile => h('option', { value: profile.id }, profile.model)));
      if (state.catalog?.length) model.value = state.catalog[0].id;
      const previousConnector = connector.value;
      const ports = selectedProfile()?.connectors || { J7: { usage: ['fan-pwm-with-optional-tach'] } };
      connector.replaceChildren(...Object.entries(ports).map(([key, port]) =>
        h('option', { value: key }, `${key} · ${(port.usage || []).join(' / ')}`)));
      connector.value = ports[previousConnector] ? previousConnector : Object.keys(ports)[0];
      let fanState = null;
      if (fanMode) {
        try { const response = await ctx.cmd('fan.op', { op: 'status' }); fanState = response.fan; fans = fanState?.inventory?.instances || []; blocked = fanState?.topology_blocked || {}; } catch (_) { fans = []; blocked = {}; }
      }
      if (disposed || sequence !== refreshSequence) return;
      const previous = device.value;
      device.replaceChildren(h('option', { value: '__new__' }, '新建禁用风扇'), ...fans.map(fan => h('option', { value: fan.id }, fan.name || fan.id)));
      const boundId = state.topology?.bindings?.[0]?.device_id;
      hatName.value = state.topology?.hats?.[0]?.name || 'D1 HAT';
      device.value = fans.some(fan => fan.id === previous) ? previous
        : fans.some(fan => fan.id === boundId) ? boundId : '__new__';
      const selected = fans.find(fan => fan.id === device.value);
      if (selected) tach.checked = selected.tach_gpio != null;
      mapping.textContent = JSON.stringify(fanMode ? { topology: state.topology, resolved: state.resolved,
        pending_operation: state.pending_operation } : { hats: state.topology.hats, compatible: state.board?.compatible,
        pending_operation: state.pending_operation }, null, 2);
      onState(state, fanState);
      paint();
    } catch (err) { if (!disposed && sequence === refreshSequence) { readError = err.message || String(err); state = null; paint(); } }
  }
  paint();
  connector.addEventListener('change', () => { electrical.checked = false; paint(); });
  model.addEventListener('change', paint);
  device.addEventListener('change', () => {
    const existing = fans.find(fan => fan.id === device.value);
    if (existing) {
      tach.checked = existing.tach_gpio != null;
      polarity.value = existing.active_low === true ? 'true' : 'false';
      period.value = String(existing.period_ns || 40000);
      pulses.value = String(existing.pulses_per_rev || 2);
    }
  });
  return { el: root, refresh, dispose() { disposed = true; } };
}
