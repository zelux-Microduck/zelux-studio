import { JOINTS } from './duck2d.js';
import { legIdsMirrored, mirrorLegId } from './servo-mapping.js';

const validId = id => Number.isInteger(id) && id >= 0 && id < 254;

export function maintenanceView(state) {
  const servos = state?.servos || {};
  const profile = servos.maintenance;
  const fallback = {
    available: false, model: false, operations: {}, position: null,
    reason: profile?.reason || (state?.servo_session ? '未收到维护能力，请核对配套 Agent 和 robotd 版本。' : '接管后读取设备的维护能力。'),
    joints: (servos.items || []).filter(row => validId(row?.id)).map(row => ({ id: row.id, name: row.name || String(row.id) })),
  };
  if (profile?.schema !== 'zelux.servo-maintenance/v1' || profile.available !== true) return fallback;
  const { joints, capabilities: caps = {}, unit, target, position_min: min, position_max: max } = profile;
  if (!Array.isArray(joints) || !joints.length || !joints.every(j => validId(j?.id) && typeof j.name === 'string' && j.name)
      || new Set(joints.map(j => j.id)).size !== joints.length) return fallback;
  const position = typeof unit === 'string' && unit && Number.isFinite(min) && Number.isFinite(max) && min < max
    ? { unit, min, max, step: unit === 'ticks' ? 1 : 'any' } : null;
  const mirrored = legIdsMirrored(state);
  const names = new Map(JOINTS.map(j => [mirrorLegId(j.id, mirrored), j]));
  const model = profile.layout_id === 'microduck-15' && joints.length === names.size
    && unit === 'ticks' && target === 2048 && profile.ticks_per_turn === 4096
    && joints.every(j => names.get(j.id)?.key === j.name);
  const center = Boolean(caps.center === true && position && Number.isFinite(target) && min <= target && target <= max);
  const stsEditor = caps.registers === true && profile.register_map === 'feetech-sts-hd1910/v1';
  return {
    available: true, model, position, target, reason: '', profileId: profile.profile_id,
    joints: joints.map(({ id, name }) => ({ id, name, ...(model ? { label: names.get(id).cn, group: names.get(id).group } : {}) })),
    operations: {
      center, restore: caps.restore === true, read: caps.read === true, torque: caps.torque === true,
      single_goal: Boolean(caps.goal === true && position), direction: caps.software_direction === true,
      registers: stsEditor, trim: stsEditor,
      pose: model && caps.goal === true && caps.torque === true && servos.capabilities?.feedback_pose === true,
    },
  };
}

// robot.state carries logical CAD angles independently of the maintenance lease.
// Register samples in servos.items may still be cached after releasing the bus.
export function hasFreshJointPositions(robot) {
  const joints = robot?.state?.joints;
  return robot?.telemetry?.source === 'robotd.robot.state' && robot.telemetry.fresh === true
    && Array.isArray(joints) && joints.length === JOINTS.length && joints.every(Number.isFinite);
}

export function servoPreviewState(state, online, view) {
  if ((state.servo_session || state.servos?.maintenance?.available === true) && !view.model) return null;
  if (online && state.servo_session) return state;
  const robot = state.robot;
  if (online && hasFreshJointPositions(robot)) {
    return { robot, imu: state.imu };
  }
  return {}; // Neutral reference while waiting for a fresh pose.
}

export function jointGroups(joints) {
  const groups = new Map();
  for (const joint of joints) {
    const label = joint.group || '设备关节';
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(joint);
  }
  return groups;
}

export function confirmedCenter(plan, requested, view) {
  if (typeof plan?.plan_id !== 'string' || !plan.plan_id.trim() || !Array.isArray(plan.rows) || !plan.rows.length
      || typeof plan.unit !== 'string' || !plan.unit || !Number.isFinite(plan.target)
      || plan.target !== view.target || plan.unit !== view.position?.unit) {
    throw new Error('设备返回的中位预览缺少目标、单位或确认编号，请重新预览。');
  }
  const ids = plan.rows.map(r => r?.id);
  if (ids.length !== requested.length || new Set(ids).size !== ids.length
      || !plan.rows.every(r => validId(r?.id) && requested.includes(r.id) && Number.isFinite(r.pos) && r.target === plan.target)) {
    throw new Error('设备返回的关节或目标与中位预览请求不一致，请重新预览。');
  }
  const summary = plan.rows.map(row => {
    const delta = Number.isFinite(row.diff_deg) ? `（${row.diff_deg > 0 ? '+' : ''}${row.diff_deg}°）` : '';
    const offset = Number.isFinite(row.offset) && Number.isFinite(row.planned_offset)
      ? `，偏移 ${row.offset} → ${row.planned_offset}` : '';
    return `${row.id} 号 ${row.name || ''} · ${row.pos} → ${row.target} ${plan.unit}${delta}${offset}`;
  });
  if (Number.isFinite(plan.warning_deg) && plan.warning_deg >= 0) {
    const large = plan.rows.filter(row => Number.isFinite(row.diff_deg) && Math.abs(row.diff_deg) > plan.warning_deg);
    if (large.length) summary.push(`注意：${large.length} 颗偏差超过 ${plan.warning_deg}°。`);
  }
  return { ids, summary: summary.join('\n') };
}
