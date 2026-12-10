// One press belongs to one socket, even if the start acknowledgement arrives after release.
export function voiceHold(ctx) {
  let press = null;
  function start() {
    if (press || !ctx.link.online) return;
    const versioned = ctx.state()?.ai?.capture?.version >= 1;
    const args = versioned
      ? { request_id: Array.from(crypto.getRandomValues(new Uint8Array(16)),
        byte => byte.toString(16).padStart(2, '0')).join('') } : {};
    const current = { args, ws: ctx.link.ws, released: false };
    press = current;
    current.started = ctx.run('ai.op', { op: 'listen', on: true, ...args })
      .then(() => true, () => {
        if (press === current) press = null;
        return false;
      });
  }
  async function finish(cancel = false) {
    const current = press;
    if (!current || current.released) return;
    current.released = true;
    try {
      if (!await current.started || !ctx.link.online || ctx.link.ws !== current.ws) return;
      const args = { op: 'listen', on: false, ...current.args,
        ...(cancel && current.args.request_id ? { cancel: true } : {}) };
      await ctx.run('ai.op', args, { timeout: 30000 });
    } catch { /* ctx.run displays the server error. */ }
    finally { if (press === current) press = null; }
  }
  return { start, finish };
}
