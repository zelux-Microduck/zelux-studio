// Presentation only: robotd owns the actual execution state and fault reason.
export function executionText(execution) {
  if (!execution || typeof execution !== 'object') return '状态未知（robotd 未提供执行诊断）';
  const names = { limp: '未初始化', homing: '初始化中', parking: '停车中，等待 HOME 反馈',
    holding: '保持姿态，策略未启用', policy: '策略运行中', fault: '执行故障：禁止启用策略，请处理原因并确认力矩状态' };
  const parts = [execution.profile || '未知配置', names[execution.state] || '未知状态'];
  if (execution.fault) parts.push('原因：' + execution.fault);
  const number = value => typeof value === 'number' && Number.isFinite(value) ? String(value) : '未知';
  parts.push('动作系数 ' + number(execution.action_scale), '头/腿滤波 ' + number(execution.head_lowpass) + '/' + number(execution.legs_lowpass));
  const driver = execution.driver;
  if (driver) {
    parts.push(driver.contract || '未知驱动契约', '速度倍率 ' + number(driver.speed_steps_per_count));
    parts.push(driver.armed === true ? '原生参数已应用并确认' : '原生参数未应用');
    if (driver.restore_pending) parts.push('保留参数恢复记录（卸力时恢复）');
  }
  if (execution.battery_raw_v != null) parts.push('原始电压 ' + number(execution.battery_raw_v) + ' V · 样本年龄 ' + number(execution.battery_age_ms) + ' ms');
  parts.push('健康检查不等于运动验收');
  return parts.join(' · ');
}
