/* AI 页：语音（按住说话）+ 对话流 + 技能库 + 模型配置。
   语音状态机只用后端上报的 listening/speaking，不自己编"正在识别"。 */

import {
  h, icon, btn, card, chip, fmt, get, DASH, switchEl, toast,
} from '../ui.js';
import { voiceHold } from '../voice-hold.js';

let unsub = null;
let unsubEvent = null;
let ctxRef = null;
let el = {};
let messages = [];
let skills = [];
let thinking = false;
let releaseMic = null;
let streamingNode = null;
let replyMark = 0;
let cfgLoaded = false;
let savedWake = null;
let configRequest = null;
let configSocket = null;
let nextConfigRead = 0;
let speakerReadAt = 0;

export function page(ctx) {
  ctxRef = ctx;
  messages = [];
  skills = [];
  thinking = false;
  streamingNode = null;
  replyMark = 0;
  cfgLoaded = false;
  savedWake = null;
  configRequest = null;
  configSocket = null;
  nextConfigRead = 0;
  speakerReadAt = 0;

  /* ---------------- 语音 ---------------- */
  const micBtn = h('button', {
    class: 'mic-btn', type: 'button', 'data-state': 'idle',
    'aria-label': '按住说话', title: '按住说话，松开发送',
  }, icon('mic', 34));
  const micState = h('div.mic-state', { role: 'status' }, '正在读取语音状态');
  const micHint = h('div.mic-hint');
  const latChip = h('span', {}, '');
  const outputLevel = btn('扬声器设置', { onClick: () => ctx.go('/hardware') });
  outputLevel.hidden = true;

  const stopVoice = btn('停止语音', { onClick: () => ctx.run('ai.op', { op: 'voice_stop' }).catch(() => {}) });
  const voiceCard = card({ title: '语音', actions: [stopVoice] },
    h('div.mic-zone', {}, micBtn, micState, micHint),
    h('div.row-between', { style: { marginTop: '10px' } },
      outputLevel,
      latChip));

  releaseMic = bindMic(micBtn, ctx);

  /* ---------------- 对话 ---------------- */
  const chat = h('div.chat', { role: 'log', 'aria-live': 'polite' });
  const chatInput = h('input.input', {
    placeholder: '打字问它，比如「现在电量多少」',
    'aria-label': '输入对话内容',
    onkeydown: (e) => { if (e.key === 'Enter') sendChat(); },
  });
  const chatCard = card({ title: '对话', sub: '技能优先，命中就不走大模型' },
    chat,
    h('div.row', { style: { marginTop: '10px' } }, chatInput,
      btn('发送', { kind: 'primary', icon: 'send', onClick: () => sendChat() })));

  /* ---------------- 技能 ---------------- */
  const skillGrid = h('div.skills-grid', {});
  const skillNote = h('div.hint-line', {});
  const skillCard = card({
    title: '技能库',
    sub: '命中就本地执行，0 次大模型往返',
    actions: [btn('安装技能', { icon: 'upload', onClick: () => installSkill() })],
  }, skillNote, skillGrid);

  /* ---------------- 模型 ---------------- */
  const baseUrl = h('input.input.mono', { placeholder: 'https://api.example.com/v1', 'aria-label': 'base_url' });
  const modelName = h('input.input.mono', { placeholder: '模型名，比如 doubao-seed', 'aria-label': '模型名' });
  const apiKey = h('input.input.mono', { type: 'password', placeholder: '留空表示不改', 'aria-label': 'API Key' });
  const provider = h('input.input.mono', { placeholder: 'openai_compatible', 'aria-label': '提供方' });
  const keyChip = h('span', {});
  const saveBtn = btn('保存配置', { kind: 'primary', onClick: () => saveCfg() });
  const testBtn = btn('测试已保存的模型', { icon: 'bolt', onClick: () => testCfg() });
  const cfgResult = h('div.hint-line', {});
  const choice = (value, label) => h('option', { value }, label);
  const field = (label, control) => h('label.field', {}, h('span.field-label', label), control);
  const mode = h('select.input', {}, choice('cloud', '云端模型'), choice('local', '主控本地模型'));
  const localModel = h('input.input', { placeholder: 'local' });
  const fallback = h('input', { type: 'checkbox', disabled: true });
  const fallbackField = field('云端暂不可用时，本轮使用主控本地模型', fallback);
  fallbackField.hidden = true;
  const voice = h('select.input');
  const style = h('select.input', {}, choice('normal', '常规'), choice('roast', '吐槽'));
  const wake = h('input', { type: 'checkbox' });
  const adaptive = h('input', { type: 'checkbox' });
  const adaptiveField = field('唤醒后按环境噪声调节收音', adaptive);
  adaptiveField.hidden = true;
  const keyword = h('input.input', { placeholder: '小鸭小鸭' });
  const preset = h('select.input');
  const presetName = h('input.input', { placeholder: '输入新预设名' });
  const preview = btn('试听音色', { onClick: () =>
    ctx.run('ai.op', { op: 'voice_preview', voice_id: voice.value }, { timeout: 30000 }).catch(() => {}) });
  const localField = field('本地模型名', localModel);
  const extras = h('div.model-form', { hidden: true },
    field('对话模型来源', mode), fallbackField, localField, field('音色', voice), preview,
    field('说话风格', style), field('启用语音唤醒', wake), field('模型支持的唤醒词', keyword), adaptiveField);
  const cloudPresets = h('div.model-form', { hidden: true },
    field('云端预设', preset), field('将当前云端配置另存为', presetName));
  const cloudFields = h('div.model-form', { hidden: true },
    field('Base URL', baseUrl), field('云端模型名', modelName),
    h('label.field.full', {}, h('span.field-label', 'API Key', keyChip), apiKey), field('Provider', provider));
  function showModelFields() {
    const local = !extras.hidden && mode.value === 'local';
    fallbackField.hidden = extras.hidden || local || fallback.disabled;
    localField.hidden = !(local || (!fallbackField.hidden && fallback.checked));
    cloudFields.hidden = local;
    cloudPresets.hidden = extras.hidden || local;
  }
  mode.addEventListener('change', showModelFields);
  fallback.addEventListener('change', showModelFields);
  preset.addEventListener('change', async () => {
    if (!preset.value) return;
    try { applyCfg(await ctx.run('ai.op', { op: 'config', cloud_preset: preset.value })); }
    catch { await loadConfig(true); }
  });

  const modelCard = card({ title: '模型配置' }, extras, cloudFields, cloudPresets,
    h('div.row', { style: { marginTop: '10px' } }, saveBtn, testBtn, cfgResult));

  const pageEl = h('div.page', {},
    h('div.page-head', {},
      h('div', {},
        h('h1.page-title', 'AI 语音'),
        h('div.page-desc', '说话、对话、装技能。技能命中时 0 次大模型往返，端到端更快。')),
      h('div.page-head-actions', {}, h('span', { id: 'ai-chips' }))),
    h('div.ai-layout', {}, h('div.stack', {}, voiceCard), h('div.stack', {}, chatCard)),
    skillCard,
    modelCard);

  el = {
    micBtn, micState, micHint, latChip, chat, chatInput, skillGrid, skillNote,
    baseUrl, modelName, apiKey, provider, keyChip, cfgResult, chips: pageEl.querySelector('#ai-chips'),
    saveBtn, testBtn, mode, localModel, voice, style, wake, keyword, preset, presetName, extras, cloudFields,
    showModelFields, stopVoice, outputLevel, adaptive, adaptiveField, fallback,
  };

  renderChat();
  return pageEl;
}

export function mount(ctx) {
  ctxRef = ctx;
  unsub = ctx.store.subscribe(() => paint(ctx));
  unsubEvent = ctx.link.onEvent((name, data) => onEvent(name, data));
  paint(ctx);
  loadSkills();
}

export function unmount() {
  releaseMic?.();
  releaseMic = null;
  if (unsub) unsub();
  if (unsubEvent) unsubEvent();
  unsub = null;
  unsubEvent = null;
  ctxRef = null;
  el = {};
  messages = [];
  skills = [];
  streamingNode = null;
}

/* ---------------------------------------------------------------- 状态 */
function paint(ctx) {
  const st = ctx.state() || {};
  const ai = st.ai || {};
  if (ctx.link.online) {
    if (configSocket !== ctx.link.ws) {
      streamingNode = null;
      configSocket = ctx.link.ws;
      cfgLoaded = false;
      savedWake = null;
      configRequest = null;
      nextConfigRead = 0;
      speakerReadAt = 0;
    }
    if (!cfgLoaded && !configRequest && Date.now() >= nextConfigRead) void loadConfig();
  }
  let state = 'idle';
  if (ai.speaking) state = 'speaking';
  else if (ai.listening) state = 'listening';
  else if (ai.thinking || thinking) state = 'thinking';

  el.micBtn.dataset.state = ctx.link.online ? state : 'idle';
  const modern = ai.capture?.version >= 1;
  if (modern && ctx.link.online && !document.hidden && Date.now() >= speakerReadAt) {
    speakerReadAt = Date.now() + 15000;
    const button = el.outputLevel;
    ctx.cmd('hardware.op', { op: 'speaker_status' }).then(({ speaker }) => {
      if (button !== el.outputLevel) return;
      button.hidden = !speaker?.available;
      button.textContent = speaker?.muted ? '扬声器已静音' : `扬声器音量 ${speaker?.volume ?? '—'}%`;
    }).catch(() => {});
  }
  const micReady = modern ? ai.capture.available && ai.asr && ai.asr !== 'none' : ai.ready !== false;
  el.micBtn.disabled = !ctx.link.online || !micReady;
  el.saveBtn.disabled = !ctx.link.online || !cfgLoaded;
  el.testBtn.disabled = !ctx.link.online || !cfgLoaded;
  el.stopVoice.hidden = !modern;
  el.stopVoice.disabled = !ctx.link.online || !(ai.speaking || ai.listening || ai.thinking || thinking);

  const lat = ai.latency_ms;
  const budget = ai.budget_ms || 2000;
  el.latChip.replaceChildren(
    lat == null
      ? chip('时延 —')
      : chip(`${fmt.int(lat)} ms${lat < budget ? ' · 达标' : ' · 超 2 s'}`, lat < budget ? 'ok' : 'warn'));

  const model = ({ local: '本地模型', cloud: '云端模型' })[ai.model_mode] || '模型';
  const modelChip = !ctx.link.online ? '模型状态待确认' : ({ ready: model + '可用', configured: model + '已配置', unavailable: model + '未就绪',
    unconfigured: model + '未配置' })[ai.model_status] || (ai.ready ? '模型已配置' : '模型状态待确认');
  const endpoint = value => value == null ? '待验证' : value ? '可用' : '上次打开失败';
  el.chips.replaceChildren(
    chip(modelChip, ctx.link.online && ai.model_status === 'ready' ? 'ok' : ''),
    chip(`${ai.skills ?? 0} 个技能`),
    ...(ai.skills_failed ? [chip(`${ai.skills_failed} 个技能加载失败`, 'warn')] : []),
    chip(`ASR ${ai.asr || '—'}`),
    chip(`TTS ${ai.tts || '—'}`),
    ...(modern ? [chip(`麦克风${endpoint(ai.capture.mic_available)}`),
      chip(`扬声器${endpoint(ai.capture.speaker_available)}`)] : []),
  );

  const [label, hint] = microphoneText(ai, state, ctx.link.online);
  if (el.micState.textContent !== label) el.micState.textContent = label;
  if (el.micHint.textContent !== hint) el.micHint.textContent = hint;
}

function microphoneText(ai, state, online) {
  if (!online) return ['主控未连接', '连接恢复后可使用语音。'];
  const capture = ai.capture || {};
  if (capture.phase === 'wake_feedback') return ['已唤醒', '听到提示音或看到「请说话」后提问。'];
  if (state === 'listening') return capture.source === 'wake'
    ? ['请说话', '说完稍停，机器人会自动回答。']
    : ['正在录音', '松开后发送。'];
  if (state === 'speaking') return ['正在播报', capture.version >= 1 ? '可点「停止语音」打断。' : ''];
  if (state === 'thinking') return ['正在处理', ''];
  const enabled = capture.wake_enabled ?? savedWake?.enabled;
  const word = capture.wake_keyword || savedWake?.keyword;
  const label = enabled == null ? '空闲' : `语音唤醒已${enabled ? '开启' : '关闭'}${word ? ` ·「${word}」` : ''}`;
  if (capture.version >= 1) {
    if (!ai.asr || ai.asr === 'none') return [label, '语音识别引擎未就绪，可打字使用技能。'];
    if (!capture.available || capture.mic_available === false)
      return [label, capture.error || '麦克风未就绪，请检查 HAT 扩展板的输入。'];
    if (enabled && (ai.wake === 'ptt' || ai.wake === 'none')) return [label, '唤醒引擎未就绪，可按住说话。'];
    if (enabled && capture.wake_monitoring === true && capture.mic_available === true && ai.wake && word)
      return [`正在等待「${word}」`, '听到提示音或看到「请说话」后提问，也可按住说话。'];
  } else if (ai.ready === false) return ['语音未就绪', '可检查下方模型配置，或打字使用技能。'];
  return [label, '按住说话，松开发送。'];
}

/* ---------------------------------------------------------------- 语音 */
function bindMic(mic, ctx) {
  const hold = voiceHold(ctx);
  const cancel = () => { void hold.finish(true); };
  const hidden = () => { if (document.hidden) cancel(); };
  mic.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    mic.setPointerCapture?.(e.pointerId);
    hold.start();
  });
  mic.addEventListener('pointerup', e => { if (e.isPrimary) void hold.finish(); });
  mic.addEventListener('pointercancel', cancel);
  mic.addEventListener('lostpointercapture', cancel);
  mic.addEventListener('blur', cancel);
  window.addEventListener('blur', cancel);
  document.addEventListener('visibilitychange', hidden);
  mic.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) hold.start();
    }
  });
  mic.addEventListener('keyup', (e) => {
    if (e.key === 'Enter' || e.code === 'Space') void hold.finish();
  });
  return () => {
    cancel();
    window.removeEventListener('blur', cancel);
    document.removeEventListener('visibilitychange', hidden);
  };
}

/* ---------------------------------------------------------------- 事件 */
function onEvent(name, data) {
  if (!ctxRef) return;
  if (name === 'ai.asr_final') {
    if (data.text) pushMsg('me', data.text);
  } else if (name === 'ai.asr_partial') {
    if (data.text) el.micHint.textContent = `在听：${data.text}`;
  } else if (name === 'ai.delta') {
    thinking = false;
    if (!streamingNode || streamingNode.msg.turn !== data.turn) {
      streamingNode = pushMsg('ai', '', { streaming: true, turn: data.turn,
        socket: configSocket, model_route: data.model_route });
    }
    streamingNode.msg.text += data.text || '';
    if (streamingNode.body) streamingNode.body.textContent = streamingNode.msg.text;
  } else if (name === 'ai.reply') {
    thinking = false;
    const last = messages[messages.length - 1];
    if (data.turn != null || streamingNode || last?.role !== 'ai' ||
        last.text !== data.text || Date.now() - last.at >= 2500) finishChatReply(data);
    replyMark = Date.now();
  } else if (name === 'ai.error') {
    thinking = false;
    streamingNode = null;
    if (data.error) toast(data.error, 'error', 6000);
  } else if (name === 'ai.latency') {
    if (data.total != null) {
      const budget = data.budget || 2000;
      el.latChip.replaceChildren(chip(`${fmt.int(data.total)} ms${data.total < budget ? ' · 达标' : ' · 超 2 s'}`,
        data.total < budget ? 'ok' : 'warn'));
    }
  }
}

/* ---------------------------------------------------------------- 对话 */
function finishChatReply(data) {
  if (!data.text) return;
  const meta = { source: data.source, skill: data.skill, model_route: data.model_route,
    interrupted: data.interrupted === true, streaming: false };
  const existing = data.turn == null ? streamingNode?.msg :
    messages.find(m => m.role === 'ai' && m.turn === data.turn && m.socket === configSocket);
  if (existing) {
    Object.assign(existing, meta, { text: data.text });
    if (existing === streamingNode?.msg) streamingNode = null;
    renderChat();
  } else {
    pushMsg('ai', data.text, { ...meta, turn: data.turn, socket: configSocket });
  }
}

function pushMsg(role, text, extra = {}) {
  const msg = { role, text, at: Date.now(), ...extra };
  messages.push(msg);
  if (messages.length > 40) messages.shift();
  renderChat();
  const node = el.chat.lastElementChild;
  el.chat.scrollTop = el.chat.scrollHeight;
  return { msg, body: node ? node.querySelector('.bubble-msg') : null };
}

function renderChat() {
  if (!el.chat) return;
  if (!messages.length) {
    el.chat.replaceChildren(h('div.empty', {},
      h('strong', {}, '还没有对话'),
      h('p', {}, '按住麦克风说话，或在下方输入问题。')));
    return;
  }
  el.chat.replaceChildren(...messages.map((m) => {
    const body = h('div.bubble-msg', m.text || (m.streaming ? '…' : ''));
    if (m === streamingNode?.msg) streamingNode.body = body;
    const meta = h('div.bubble-meta', {},
      h('span', {}, fmt.clock(m.at / 1000)),
      m.skill ? h('span', {}, `技能 ${m.skill}`) : null,
      m.model_route === 'local_fallback' ? h('span', {},
        m.skill ? '本轮由主控本地模型选择技能' : '本轮由主控本地模型回答') : null,
      m.interrupted ? h('span', {}, '回复已中断') : null,
      m.role === 'ai' ? h('button', {
        class: 'bubble-play', type: 'button',
        onclick: () => say(m.text),
      }, '播放') : null);
    return h('div', { class: `bubble-row${m.role === 'me' ? ' me' : ''}` },
      h('div', {}, body, meta));
  }));
  if (thinking) {
    el.chat.append(h('div.bubble-row', {}, h('div', {},
      h('div.bubble-msg', '…'),
      h('div.bubble-meta', {}, h('span', {}, '在想')))));
  }
  el.chat.scrollTop = el.chat.scrollHeight;
}

async function sendChat() {
  const ctx = ctxRef;
  if (!ctx || thinking) return;
  const chat = el.chat;
  const socket = ctx.link.ws;
  const text = (el.chatInput.value || '').trim();
  if (!text) { el.chatInput.focus(); return; }
  el.chatInput.value = '';
  pushMsg('me', text);
  thinking = true;
  paint(ctx);
  const before = Date.now();
  try {
    const res = await ctx.run('ai.op', { op: 'chat', text }, { timeout: 90000 });
    if (chat !== el.chat || socket !== ctx.link.ws) return;
    if (res && res.ok === false) {
      pushMsg('ai', res.error || '没答上来', { bad: true });
    } else if (res?.speech && (res.turn != null || replyMark < before)) {
      finishChatReply({ ...res, text: res.speech });
    }
  } catch (err) {
    if (chat === el.chat && socket === ctx.link.ws) pushMsg('ai', err.message || '出错了', { bad: true });
  } finally {
    if (chat === el.chat) {
      thinking = false;
      renderChat();
      if (ctxRef) paint(ctxRef);
    }
  }
}

function say(text) {
  if (!ctxRef || !text) return;
  ctxRef.run('ai.op', { op: 'say', text }).catch(() => {});
}

/* ---------------------------------------------------------------- 技能 */
async function loadSkills() {
  const ctx = ctxRef;
  if (!ctx || !ctx.link.online) return;
  try {
    const res = await ctx.cmd('ai.op', { op: 'skills' });
    skills = res?.items || [];
    renderSkills(res?.errors || {});
  } catch (err) {
    el.skillNote.textContent = `技能列表读不到：${err.message || err}`;
  }
}

function renderSkills(errors = {}) {
  if (!el.skillGrid) return;
  el.skillNote.textContent = skills.length
    ? `${skills.length} 个技能已加载；关掉的技能不会被匹配到。`
    : '还没装技能。技能就是一个小目录（skill.json + handler.py）。';
  if (!skills.length) {
    el.skillGrid.replaceChildren(h('div.empty', { style: { gridColumn: '1 / -1' } },
      h('strong', {}, '技能库是空的'),
      h('p', {}, '点右上角「安装技能」，给一个 zip 路径或下载地址。')));
    return;
  }
  el.skillGrid.replaceChildren(...skills.map((s) => {
    const err = s.last_error || s.error || errors[s.id];
    return h('div.skill-card', { dataset: { off: s.enabled ? '0' : '1' } },
      h('div.top', {},
        h('span.ic', {}, icon('ai', 15)),
        h('span.nm.grow', { title: s.id }, s.name || s.id),
        switchEl(Boolean(s.enabled), (on) => toggleSkill(s.id, on), { label: `${s.name} 开关` })),
      h('div.desc', s.description || '没有描述'),
      err ? h('div.hint-line', { style: { color: 'var(--danger-ink)' } }, `错误：${err}`) : null,
      h('div.foot', {},
        h('span.skill-id', {}, `${s.id}${s.version ? ` v${s.version}` : ''}`),
        btn('卸载', {
          size: 'sm', kind: 'ghost', icon: 'trash',
          onClick: () => uninstallSkill(s.id, s.name || s.id),
        })));
  }));
}

async function toggleSkill(id, on) {
  const ctx = ctxRef;
  if (!ctx) return;
  try {
    await ctx.run('ai.op', { op: 'skill_toggle', id, on });
    const s = skills.find((x) => x.id === id);
    if (s) s.enabled = on;
    renderSkills();
    toast(`${id} ${on ? '已启用' : '已停用'}`, 'ok', 1800);
  } catch { loadSkills(); }
}

async function uninstallSkill(id, name) {
  const ctx = ctxRef;
  if (!ctx) return;
  const ok = await ctx.confirm({
    title: `卸载 ${name}`,
    message: '目录会被移到 state_dir/skills_removed，不是彻底删除，还能手工找回来。',
    okText: '卸载',
    danger: true,
  });
  if (!ok) return;
  try {
    await ctx.run('ai.op', { op: 'skill_uninstall', id });
    toast(`已卸载 ${id}`, 'ok');
    loadSkills();
  } catch { /* 已提示 */ }
}

async function installSkill() {
  const ctx = ctxRef;
  if (!ctx) return;
  const input = await ctx.ask({
    title: '安装技能',
    label: 'zip 路径或下载地址',
    placeholder: 'D:/skills/weather.zip 或 https://…/weather.zip',
    hint: 'zip 里要有 skill.json（id / name / entry）。装了会立刻热加载。',
    mono: true,
    okText: '安装',
  });
  if (!input) return;
  const isUrl = /^https?:\/\//i.test(input);
  try {
    const res = await ctx.run('ai.op', isUrl ? { op: 'skill_install', url: input } : { op: 'skill_install', zip_path: input },
      { timeout: 90000 });
    toast(`已安装 ${res?.id || res?.name || '技能'}`, 'ok', 4200);
    loadSkills();
  } catch { /* 已提示 */ }
}

/* ---------------------------------------------------------------- 模型配置 */
async function loadConfig(force = false) {
  const ctx = ctxRef;
  if (!ctx || !ctx.link.online || configRequest || (cfgLoaded && !force)) return;
  const request = {};
  configRequest = request;
  try {
    const res = await ctx.cmd('ai.op', { op: 'config' });
    if (request !== configRequest || ctx !== ctxRef) return;
    cfgLoaded = true;
    applyCfg(res || {});
    paint(ctx);
  } catch { nextConfigRead = Date.now() + 5000; }
  finally { if (request === configRequest) configRequest = null; }
}

function applyCfg(cfg) {
  if (!el.baseUrl) return;
  el.baseUrl.value = cfg.base_url || '';
  el.modelName.value = cfg.model || '';
  el.provider.value = cfg.provider || '';
  savedWake = typeof cfg.wake_enabled === 'boolean' ? { enabled: cfg.wake_enabled, keyword: cfg.wake_keyword } : null;
  el.extras.hidden = !('model_mode' in cfg);
  el.fallback.disabled = typeof cfg.cloud_fallback_local !== 'boolean';
  el.fallback.checked = cfg.cloud_fallback_local === true;
  if (!el.extras.hidden) {
    const options = entries => entries.map(item => h('option', { value: item.id }, item.name || item.id));
    el.mode.value = cfg.model_mode;
    el.localModel.value = cfg.local_model || 'local';
    el.voice.replaceChildren(...options(cfg.voices || []));
    el.voice.value = cfg.voice_id || '';
    el.style.value = cfg.voice_style || 'normal';
    el.wake.checked = !!cfg.wake_enabled;
    el.adaptiveField.hidden = typeof cfg.adaptive_speech_threshold !== 'boolean';
    el.adaptive.checked = cfg.adaptive_speech_threshold === true;
    el.keyword.value = cfg.wake_keyword || '';
    el.preset.replaceChildren(h('option', { value: '' }, '自定义'), ...options(cfg.cloud_presets || []));
    el.preset.value = cfg.cloud_preset || '';
    el.presetName.value = '';
  }
  el.showModelFields();
  el.apiKey.value = '';
  el.apiKey.placeholder = cfg.api_key || (cfg.has_key ? 'sk-***' : 'sk-…');
  el.keyChip.replaceChildren(
    cfg.has_key ? chip(`已配置 ${cfg.api_key || 'sk-***'}`, 'ok') : chip('没有 key', 'danger'));
}

async function saveCfg() {
  const ctx = ctxRef;
  if (!ctx) return;
  const args = { op: 'config' };
  if (!el.cloudFields.hidden) Object.assign(args, {
    base_url: el.baseUrl.value.trim(),
    model: el.modelName.value.trim(),
    provider: el.provider.value.trim() || 'openai_compatible',
  });
  const key = el.apiKey.value.trim();
  if (!el.extras.hidden) {
    Object.assign(args, { model_mode: el.mode.value, local_model: el.localModel.value.trim(),
      voice_style: el.style.value, wake_enabled: el.wake.checked, wake_keyword: el.keyword.value.trim() });
    if (el.voice.value) args.voice_id = el.voice.value;
    if (!el.cloudFields.hidden && !el.fallback.disabled) args.cloud_fallback_local = el.fallback.checked;
    if (!el.adaptiveField.hidden) args.adaptive_speech_threshold = el.adaptive.checked;
    if (!el.cloudFields.hidden && el.presetName.value.trim()) args.save_cloud_preset = el.presetName.value.trim();
  }
  if (!el.cloudFields.hidden && key) args.api_key = key;
  try {
    const res = await ctx.run('ai.op', args);
    applyCfg(res || {});
    paint(ctx);
    el.cfgResult.textContent = '已保存。';
    cfgLoaded = true;
    toast('模型配置已保存', 'ok');
  } catch { /* 已提示 */ }
}

async function testCfg() {
  const ctx = ctxRef;
  if (!ctx) return;
  el.cfgResult.textContent = '正在测…';
  try {
    const res = await ctx.run('ai.op', { op: 'test' }, { timeout: 30000 });
    el.cfgResult.textContent = `${fmt.int(res?.ms)} ms · ${res?.reply || ''}`;
    toast(`模型通了：${fmt.int(res?.ms)} ms`, 'ok');
  } catch (err) {
    el.cfgResult.textContent = `没通：${err.message || err}`;
  }
}
