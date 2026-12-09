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
  const hatName = h('input.input', { 'aria-label': 'HAT 显示名称', value: '', maxlength: '64' });
  const connector = h('select', { 'aria-label': 'HAT 接口', 'aria-describedby': 'fan-connector-hint' });
  const connectorHint = h('div.note.note-warn#fan-connector-hint', { role: 'status', 'aria-label': '风扇接口提示' });
  const device = h('select', { 'aria-label': '关联风扇' });
  const id = h('input.input', { 'aria-label': '新风扇 ID', value: 'hat-fan-1', maxlength: '64' });
  const name = h('input.input', { 'aria-label': '新风扇名称', value: '风扇', maxlength: '64' });
  const polarity = h('select', { 'aria-label': 'PWM 极性' },
    h('option', { value: '' }, '请选择已确认的 PWM 极性'),
    h('option', { value: 'false' }, '正向：占空比越大转速越高'),
    h('option', { value: 'true' }, '反向：占空比越小转速越高'));
  const period = h('input.input', { type: 'number', 'aria-label': 'PWM 周期 ns', value: '40000', min: '1000', max: '10000000' });
  const pulses = h('input.input', { type: 'number', 'aria-label': '每转脉冲', value: '2', min: '1', max: '16' });
  const tach = h('input', { type: 'checkbox', 'aria-label': '使用 FG 测速' });
  const electrical = h('input', { type: 'checkbox', 'aria-label': '已核实接口电气连接' });
  const field = (label, input) => h('label.fan-field', {}, h('span', label), input);
  const refreshBtn = btn('刷新硬件状态', { onClick: refresh });
  const addHatBtn = btn('预览并添加 HAT', { onClick: () => work(async () => {
    const profile = selectedProfile();
    if (!profile) throw new Error('请选择 HAT 型号');
    const topology = { schema: 'zelux.hardware-topology/v1', hats: [{ id: 'hat-1', profile_id: model.value,
      name: hatName.value.trim() || selectedProfile()?.model,
      upstream: { board_header: selectedProfile()?.upstream?.header || 'main-40pin', wiring: 'standard' } }], bindings: [] };
    await commit({ topology }, `确认实际 PCB 是 ${profile.model}，且标准插接方向正确？` +
      (profile.speaker ? '支持此扬声器的主控会准备扬声器驱动，可能需要重启。' : ''));
  }) });
  const removeHatBtn = btn('预览并移除 HAT', { onClick: () => work(async () => {
    await commit({ topology: { schema: 'zelux.hardware-topology/v1', hats: [], bindings: [] } },
      '移除 HAT 及绑定？已有风扇必须先禁用并确认散热保障；不会自动删除风扇实例。');
  }) });
  const renameHatBtn = btn('预览并修改 HAT 名称', { onClick: () => work(async () => {
    const topology = { ...state.topology, hats: state.topology.hats.map(hat => ({ ...hat, name: hatName.value.trim() })) };
    await commit({ topology, electrical_confirmed: !!topology.bindings?.length }, '确认修改显示名称并保留已有接线及电气确认？稳定 ID 和接线不会改变。');
  }) });
  const bindBtn = btn('预览并绑定所选接口', { kind: 'primary', onClick: () => work(async () => {
    const request = bindingRequest();
    await commit(request, '确认绑定所选接口？新风扇仅保存为禁用状态，之后需在风扇页显式启用。原有风扇仅允许接线一致的关联。');
  }) });
  const unbindBtn = btn('预览并解绑所选接口', { onClick: () => work(async () => {
    const remaining = state.topology.bindings.filter(binding => !isSelectedPort(binding));
    await commit({ topology: { ...state.topology, bindings: remaining }, electrical_confirmed: !!remaining.length }, '解绑前必须先禁用对应风扇并确认有足够散热。继续？');
  }) });
  const overlayBtn = btn('预览所选接口设备树', { onClick: () => work(async () => {
    const topology = bindingRequest(true).topology;
    const deviceId = topology.bindings.find(isSelectedPort).device_id;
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
    if (!window.confirm('确认回滚所选接口待生效设备树配置？已运行中的 PWM 不允许在线回滚。')) return;
    const result = await ctx.run('hardware.op', { op: 'pwm_rollback', topology,
      device_id: topology.bindings.find(isSelectedPort).device_id, confirm: true });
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
      name: hatName.value.trim() || selectedProfile()?.model, upstream: { board_header: selectedProfile()?.upstream?.header || 'main-40pin', wiring: 'standard' } }];
    const deviceId = device.value && device.value !== '__new__' ? device.value : id.value.trim();
    const request = { topology: { schema: 'zelux.hardware-topology/v1', hats, bindings: fanMode
      ? [...state.topology.bindings.filter(binding => !isSelectedPort(binding)), { device_id: deviceId,
      hat_id: hats[0].id, connector: connector.value, usage: 'fan-pwm-with-optional-tach', tach: tach.checked === true }] : (state?.topology?.bindings || []) },
      electrical_confirmed: false };
    if (fanMode && !fans.some(fan => fan.id === deviceId)) request.fan = { name: name.value.trim(),
      active_low: ['true', 'false'].includes(polarity.value) ? polarity.value === 'true' : null,
      period_ns: Number(period.value), pulses_per_rev: Number(pulses.value) };
    await ctx.run('hardware.op', { op: 'save_draft', request });
    if (!disposed) { toast('仅保存草稿，未应用任何硬件配置。', 'ok'); await refresh(); }
  }) });
  const draftOverlayBtn = btn('预览草稿接口设备树', { onClick: () => work(async () => {
    const topology = state?.draft?.topology;
    if (!topology?.bindings?.some(isSelectedPort)) throw new Error('草稿没有当前所选接口的绑定');
    const deviceId = topology.bindings.find(isSelectedPort).device_id;
    const result = await ctx.cmd('hardware.op', { op: 'pwm_preview', topology, device_id: deviceId });
    if (disposed) return;
    mapping.textContent = JSON.stringify(result, null, 2);
    if (window.confirm('确认应用草稿的接口设备树预览？不会自动重启或启用输出。')) {
      const applied = await ctx.run('hardware.op', { op: 'pwm_apply', topology, device_id: deviceId,
        token: result.preview?.token || result.token, confirm: true });
      if (!disposed) mapping.textContent = JSON.stringify(applied, null, 2);
    }
  }) });
  const hatControls = h('div.row.wrap', {}, field('HAT 品牌', brand), field('HAT 型号', model), field('HAT 显示名称', hatName), addHatBtn, renameHatBtn, removeHatBtn);
  const fanControls = h('div.stack-8', {}, mountedHat,
    h('label.row', {}, h('span', {}, '风扇接口'), connector), connectorHint,
    h('details.hint-line', {}, h('summary', {}, '查看接口引脚与电气参数'), connectorInfo),
    h('div.fan-instance-fields', {}, field('关联已有或新建风扇', device),
      field('新风扇 ID', id), field('新风扇名称', name), field('PWM 极性（新建必选）', polarity),
      field('周期 ns', period), field('每转脉冲数', pulses)),
    h('label.hint-line', {}, tach, '使用所选接口的 FG 测速'),
    h('label.hint-line', {}, electrical, '已按上方接口档案核实供电、转接电路、逻辑电平与测速上拉'),
    h('div.row.wrap', {}, bindBtn, unbindBtn, overlayBtn, rollbackBtn, saveDraftBtn, draftBtn, draftOverlayBtn));
  const root = card({ title: fanMode ? '风扇接口配置' : '主控 / HAT 扩展板',
    sub: fanMode ? '选择已挂载 HAT 的接口；实际引脚由主控档案解析' : '主控自动识别；仅管理扩展板型号和挂载', actions: [refreshBtn] },
    board, note, fanMode ? fanControls : hatControls, !fanMode ? connectorInventory : null,
    !fanMode ? h('div.row.wrap', {}, saveDraftBtn) : null,
    h('div.row.wrap', {}, reconcileBtn), mapping);

  function bindingRequest(forOverlay = false) {
    if (!state?.topology?.hats?.length) throw new Error('请先添加并保存 HAT');
    requireFanConnector();
    const deviceId = device.value && device.value !== '__new__' ? device.value : id.value.trim();
    const topology = { ...state.topology, bindings: [...state.topology.bindings.filter(binding => !isSelectedPort(binding)),
      { device_id: deviceId, hat_id: state.topology.hats[0].id,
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
  function isSelectedPort(binding) {
    return binding.hat_id === state?.topology?.hats?.[0]?.id && binding.connector === connector.value;
  }
  const fanUsage = 'fan-pwm-with-optional-tach';
  function fanPortHints() {
    if (!fanMode || !state?.topology?.hats?.length) return null;
    return selectedProfile()?.fan_ports_by_board?.[state.board.id] || null;
  }
  function fanConnectorSupported(port = selectedProfile()?.connectors?.[connector.value]) {
    if (!port?.usage?.includes(fanUsage)) return false;
    const headers = state?.board?.profile?.headers;
    if (!headers) return true; // A draft can still describe wiring before board identification.
    const header = headers[selectedProfile()?.upstream?.header || 'main-40pin'];
    const pwm = port.signals?.[port.fan_signals?.pwm || 'pwm'];
    return !!header?.[pwm?.header_pin]?.pwm_pin_id;
  }
  function portUsages(port) {
    return (port.usage || []).filter(usage => usage !== fanUsage || fanConnectorSupported(port));
  }
  function requireFanConnector() {
    const hints = fanPortHints();
    if (!fanConnectorSupported() || (hints && !Object.hasOwn(hints, connector.value))) {
      throw new Error('请选择与当前主控和 HAT 匹配的 PWM 风扇接口。');
    }
  }
  function describeConnector(key, port) {
    const fanRoles = fanConnectorSupported(port) ? Object.entries(port.fan_signals || {}) : [];
    const pins = Object.entries(port.signals || {}).map(([signal, pin]) => {
      const role = fanRoles.find(([, source]) => source === signal)?.[0];
      const label = role ? `${signal} (${role === 'tach' ? 'FG' : role.toUpperCase()})` : signal;
      return `${key}.${pin.connector_pin} ${label}${pin.header_pin ? ` → ${selectedProfile()?.upstream?.reference || '排针'}.${pin.header_pin}` : ''}${pin.volts != null ? ` ${pin.volts}V` : ''}`;
    }).join('；');
    const capability = fanConnectorSupported(port)
      ? '支持 PWM 风扇绑定。请通过预览核验运行状态。'
      : '接线档案已核实；主控总线/GPIO 映射和设备绑定尚未完成，不启用输出。';
    return `${key} · ${portUsages(port).join(' / ')}\n${pins}\n${port.electrical}\n${capability}`;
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
      || (fanMode ? (state?.topology?.hats?.length ? '接口引脚由设备端解析，不填写 Linux GPIO/PWM 编号。' : '请先到 HAT 扩展板页面挂载扩展板，再返回配置风扇接口。')
        : '这里只管理扩展板型号和挂载；风扇接口请到风扇页面配置。');
    const hasHat = !!state?.topology?.hats?.length;
    const hat = state?.topology?.hats?.[0];
    const profile = (state?.catalog || []).find(profile => profile.id === hat?.profile_id);
    const ports = selectedProfile()?.connectors || {};
    const hint = fanPortHints()?.[connector.value] || '';
    connectorHint.hidden = !hint;
    if (connectorHint.textContent !== hint) connectorHint.textContent = hint;
    connectorInfo.textContent = ports[connector.value] ? describeConnector(connector.value, ports[connector.value]) : '';
    connectorInventory.replaceChildren(...Object.entries(ports).map(([key, port]) =>
      h('pre.diag-pre', {}, describeConnector(key, port))));
    mountedHat.textContent = hat ? `已挂载 HAT：${hat.name || hat.id} · ${profile?.brand || ''} / ${profile?.model || hat.profile_id}` : '尚未挂载 HAT';
    for (const button of [addHatBtn, renameHatBtn, removeHatBtn, bindBtn, unbindBtn, overlayBtn, rollbackBtn]) button.disabled = busy || !ready || !!state?.pending_operation;
    brand.disabled = model.disabled = busy || hasHat;
    connector.disabled = busy || !hasHat || !connector.children.length;
    addHatBtn.disabled ||= hasHat || !selectedProfile();
    for (const button of [renameHatBtn, removeHatBtn, bindBtn, unbindBtn, overlayBtn, rollbackBtn]) button.disabled ||= !hasHat;
    saveDraftBtn.disabled = busy || !state?.catalog?.length || ctx.link?.online === false;
    if (fanMode) saveDraftBtn.disabled ||= !hasHat;
    draftBtn.disabled = busy || !ready || !state?.draft || !!state?.pending_operation;
    draftOverlayBtn.disabled = draftBtn.disabled || !state?.draft?.topology?.bindings?.some(isSelectedPort);
    unbindBtn.disabled ||= !state?.topology?.bindings?.some(isSelectedPort);
    if (fanMode && !fanConnectorSupported()) {
      for (const button of [bindBtn, overlayBtn, rollbackBtn, saveDraftBtn, draftBtn, draftOverlayBtn]) button.disabled = true;
    }
    reconcileBtn.disabled = busy || !state?.pending_operation;
    refreshBtn.disabled = busy;
  }
  async function refresh() {
    const sequence = ++refreshSequence;
    try {
      const result = await ctx.cmd('hardware.op', { op: fanMode ? 'status' : 'catalog' });
      if (disposed || sequence !== refreshSequence) return;
      state = result.hardware;
      if (!state?.board || !state?.topology) throw new Error('设备未返回有效硬件拓扑；请确认已部署配套 Agent 和档案');
      readError = '';
      const chosen = selectedProfile() || state.catalog?.[0];
      const brands = [...new Set((state.catalog || []).map(profile => profile.brand))];
      brand.replaceChildren(...brands.map(value => h('option', { value }, value)));
      brand.value = chosen?.brand || '';
      updateModels(chosen?.id);
      const previousConnector = connector.value;
      const ports = selectedProfile()?.connectors || {};
      const hints = fanPortHints();
      const keys = fanMode && !state.topology.hats.length ? [] : Object.keys(ports).filter(key =>
        !hints || (Object.hasOwn(hints, key) && fanConnectorSupported(ports[key])));
      connector.replaceChildren(...keys.map(key =>
        h('option', { value: key }, hints ? key : `${key} · ${portUsages(ports[key]).join(' / ')}`)));
      const boundPort = state.topology.bindings.find(binding => keys.includes(binding.connector))?.connector;
      const fanKeys = keys.filter(key => fanConnectorSupported(ports[key]));
      connector.value = keys.includes(previousConnector) ? previousConnector
        : boundPort || fanKeys.find(key => ports[key].usage.length === 1) || fanKeys[0] || keys[0] || '';
      if (connector.value !== previousConnector) electrical.checked = false;
      let fanState = null;
      if (fanMode) {
        try { fanState = (await ctx.cmd('fan.op', { op: 'status' })).fan; }
        catch (err) { if (!disposed && sequence === refreshSequence) readError = err.message || String(err); }
      }
      if (disposed || sequence !== refreshSequence) return;
      fans = fanState?.inventory?.instances || [];
      blocked = fanState?.topology_blocked || {};
      const previous = device.value;
      device.replaceChildren(h('option', { value: '__new__' }, '新建禁用风扇'), ...fans.map(fan => h('option', { value: fan.id }, fan.name || fan.id)));
      const boundId = state.topology?.bindings?.find(isSelectedPort)?.device_id;
      hatName.value = state.topology?.hats?.[0]?.name || selectedProfile()?.model || '';
      device.value = fans.some(fan => fan.id === previous) ? previous
        : fans.some(fan => fan.id === boundId) ? boundId : '__new__';
      const selected = fans.find(fan => fan.id === device.value);
      if (selected) tach.checked = selected.tach_gpio != null;
      mapping.textContent = JSON.stringify(fanMode ? { topology: state.topology, resolved: state.resolved,
        pending_operation: state.pending_operation } : { hats: state.topology.hats, compatible: state.board?.compatible,
        pending_operation: state.pending_operation }, null, 2);
      onState(state, fanState);
      paint();
    } catch (err) {
      if (!disposed && sequence === refreshSequence) {
        readError = err.message || String(err);
        state = null;
        connector.replaceChildren();
        paint();
      }
    }
  }
  paint();
  connector.addEventListener('change', () => {
    electrical.checked = false;
    const boundId = state?.topology?.bindings?.find(isSelectedPort)?.device_id;
    device.value = fans.some(fan => fan.id === boundId) ? boundId : '__new__';
    showDevice();
    paint();
  });
  function updateModels(preferred) {
    const profiles = (state?.catalog || []).filter(p => p.brand === brand.value);
    model.replaceChildren(...profiles.map(p => h('option', { value: p.id }, p.model)));
    model.value = profiles.find(p => p.id === preferred)?.id || profiles[0]?.id || '';
  }
  brand.addEventListener('change', () => {
    updateModels();
    hatName.value = selectedProfile()?.model || '';
    paint();
  });
  model.addEventListener('change', () => { hatName.value = selectedProfile()?.model || ''; paint(); });
  function showDevice() {
    const existing = fans.find(fan => fan.id === device.value);
    if (existing) {
      tach.checked = existing.tach_gpio != null;
      polarity.value = existing.active_low === true ? 'true' : 'false';
      period.value = String(existing.period_ns || 40000);
      pulses.value = String(existing.pulses_per_rev || 2);
    } else {
      tach.checked = false;
      polarity.value = '';
    }
  }
  device.addEventListener('change', showDevice);
  return { el: root, refresh, dispose() { disposed = true; } };
}
