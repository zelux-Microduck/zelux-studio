// Pointer and keyboard edges share one held-key state; a click is not a hold.
export function bindPadButtons(root, send, enabled = () => true) {
  const tokens = new Map();
  const held = new Map();
  const listeners = [];
  const listen = (type, callback, capture = false) => {
    root.addEventListener(type, callback, capture);
    listeners.push([type, callback, capture]);
  };
  const call = (key, down) => {
    // The caller owns error presentation; a rejected action must not strand a key.
    try { return Promise.resolve(send(key, down)); }
    catch (error) { return Promise.reject(error); }
  };
  const release = token => {
    const entry = tokens.get(token);
    if (!entry) return;
    tokens.delete(token);
    entry.tokens.delete(token);
    if (entry.tokens.size) return;
    held.delete(entry.key);
    entry.node.classList.remove('is-down');
    entry.node.setAttribute('aria-pressed', 'false');
    call(entry.key, false).catch(() => {});
  };
  const press = (node, token) => {
    if (!node || !enabled(node.dataset.key) || tokens.has(token)) return;
    const key = node.dataset.key;
    let entry = held.get(key);
    if (!entry) {
      entry = { key, node, tokens: new Set() };
      held.set(key, entry);
      entry.tokens.add(token);
      tokens.set(token, entry);
      node.classList.add('is-down');
      node.setAttribute('aria-pressed', 'true');
      call(key, true).catch(() => {
        if (held.get(key) !== entry) return;
        for (const pending of [...entry.tokens]) release(pending);
      });
      return;
    }
    entry.tokens.add(token);
    tokens.set(token, entry);
  };
  for (const node of root.querySelectorAll('[data-key]')) {
    node.setAttribute('tabindex', '0');
    node.setAttribute('role', 'button');
    if (!node.hasAttribute('aria-label')) node.setAttribute('aria-label', node.dataset.key);
    node.setAttribute('aria-pressed', 'false');
  }
  listen('pointerdown', event => {
    if (event.button !== 0) return;
    const node = event.target.closest('[data-key]');
    if (!node || !enabled(node.dataset.key)) return;
    event.preventDefault();
    node.setPointerCapture?.(event.pointerId);
    press(node, `pointer:${event.pointerId}`);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    listen(type, event => release(`pointer:${event.pointerId}`));
  }
  listen('keydown', event => {
    if (!['Space', 'Enter'].includes(event.code)) return;
    const node = event.target.closest('[data-key]');
    if (!node) return;
    event.preventDefault();
    if (!event.repeat) press(node, `keyboard:${node.dataset.key}:${event.code}`);
  });
  listen('keyup', event => {
    if (!['Space', 'Enter'].includes(event.code)) return;
    const node = event.target.closest('[data-key]');
    if (!node) return;
    event.preventDefault();
    release(`keyboard:${node.dataset.key}:${event.code}`);
  });
  listen('blur', event => {
    const node = event.target.closest('[data-key]');
    if (!node) return;
    for (const code of ['Space', 'Enter']) release(`keyboard:${node.dataset.key}:${code}`);
  }, true);
  const reset = () => {
    for (const token of [...tokens.keys()]) release(token);
  };
  return {
    isHeld: key => held.has(key),
    reset,
    dispose() {
      reset();
      for (const [type, callback, capture] of listeners) root.removeEventListener(type, callback, capture);
    },
  };
}
