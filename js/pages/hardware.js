import { h, btn, card } from '../ui.js';
import { createHardwarePanel } from '../hardware-panel.js';
let panel = null;
let speaker = null;

function createSpeaker(ctx) {
  let state = null, busy = false, disposed = false;
  let poll = null, refreshPending = false;
  const status = h('div.hint-line', { role: 'status' }, '正在读取扬声器状态…');
  const volume = h('input.input', { type: 'number', min: 0, max: 100, step: 1, 'aria-label': '扬声器音量百分比' });
  const apply = btn('设置音量', { onClick: () => {
    if (volume.value !== '' && volume.reportValidity()) {
      request('speaker_volume', { volume: Number(volume.value) });
    }
  } });
  const mute = btn('静音', { onClick: () => request('speaker_mute', { muted: !state?.muted }) });
  const test = btn('播放测试音', { onClick: () => request('speaker_test') });
  const refresh = btn('刷新状态', { onClick: () => request('speaker_status') });
  const retry = btn('重试扬声器部署', { onClick: () => request('speaker_retry') });

  function controls() {
    const unavailable = busy || !state?.available;
    volume.disabled = apply.disabled = mute.disabled = unavailable;
    test.disabled = unavailable || !state?.can_test;
    refresh.disabled = busy;
    retry.hidden = state?.deployment !== 'error';
    retry.disabled = busy || retry.hidden;
    mute.textContent = state?.muted ? '取消静音' : '静音';
  }

  async function request(op, args = {}) {
    if (disposed) return;
    if (busy) {
      if (op === 'speaker_status') refreshPending = true;
      return;
    }
    clearTimeout(poll);
    busy = true;
    controls();
    try {
      const response = await ctx.cmd('hardware.op', { op, ...args }, { timeout: 20000 });
      if (disposed) return;
      state = response.speaker;
      if (!state?.available) {
        status.textContent = state?.reason || '设备未提供扬声器状态';
        volume.value = '';
        return;
      }
      volume.value = state.volume ?? '';
      if (state.test_played) {
        status.textContent = '设备已播放测试音，请确认实体扬声器是否出声。';
      } else if (!state.can_test && state.reason) {
        status.textContent = state.reason;
      } else if (state.muted) {
        status.textContent = '已静音';
      } else if (state.can_test) {
        status.textContent = '扬声器通路已开启';
      } else {
        status.textContent = state.line_balanced === false
          ? '左右声道静音状态不同，试音已暂停。' : '当前无法试音，请检查扬声器输出音量。';
      }
    } catch (err) {
      if (!disposed) {
        state = null;
        status.textContent = err.message || String(err);
      }
    } finally {
      busy = false;
      if (!disposed) {
        controls();
        if (refreshPending) {
          refreshPending = false;
          void request('speaker_status');
        } else if (['queued', 'preparing'].includes(state?.deployment)) {
          poll = setTimeout(() => request('speaker_status'), 2500);
        }
      }
    }
  }

  controls();
  return {
    el: card({ title: '板载扬声器' }, status, h('div.row', {}, h('label', {}, '音量 (%) ', volume), apply, mute, test, refresh, retry)),
    refresh: () => request('speaker_status'),
    dispose() { disposed = true; clearTimeout(poll); },
  };
}

export function page(ctx) {
  panel?.dispose();
  speaker?.dispose();
  const currentSpeaker = createSpeaker(ctx);
  speaker = currentSpeaker;
  panel = createHardwarePanel(ctx, { onState: currentSpeaker.refresh });
  return h('div.page', {}, h('div.page-head', {}, h('h1.page-title', 'HAT 扩展板'),
    btn('前往风扇控制', { onClick: () => ctx.go('/fan') })), panel.el, currentSpeaker.el);
}
export function mount() { panel?.refresh(); }
export function unmount() {
  panel?.dispose();
  speaker?.dispose();
  panel = speaker = null;
}
