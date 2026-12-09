import assert from 'node:assert/strict';
import { batteryReading } from '../js/ui.js';

// The compact readout is shared by the top bar and the overview badge.
// The card splits its main value and detail, so each available number appears once.
for (const [battery, summary, value, unit, detail, level] of [
  [{ pct: 50, v: 7.25, source: 'servo_volt' }, '50% · 7.25 V', '50', '%', '7.25 V · 按母线电压估算', ''],
  [{ pct: null, v: 7.8, source: 'servo_volt' }, '7.80 V', '7.80', 'V', '舵机母线', ''],
  [{ pct: 72, v: null, source: 'fuel_gauge' }, '72%', '72', '%', '系统电量计', ''],
  [{ pct: 0, v: 6.4, source: 'fuel_gauge' }, '0% · 6.40 V', '0', '%', '6.40 V · 系统电量计', 'bad'],
  [{ pct: 20 }, '20%', '20', '%', '', 'warn'],
  [{ pct: 78, v: 7.85 }, '78% · 7.85 V', '78', '%', '7.85 V', ''],
  [{ pct: '50', v: 7.3 }, '7.30 V', '7.30', 'V', '', ''],
  [null, '', '—', '', '暂无电池读数', ''],
  [{ pct: null, v: null, source: 'none' }, '', '—', '', '暂无电池读数', ''],
  [{ pct: 101, v: NaN }, '', '—', '', '暂无电池读数', ''],
]) {
  const reading = batteryReading(battery);
  assert.deepEqual([reading.summary, reading.value, reading.unit, reading.detail, reading.level],
    [summary, value, unit, detail, level]);
}
console.log('PASS: battery values, units, sources, unavailable readings and low-charge thresholds');
