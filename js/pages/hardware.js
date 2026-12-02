import { h, btn } from '../ui.js';
import { createHardwarePanel } from '../hardware-panel.js';
let panel = null;
export function page(ctx) {
  panel?.dispose();
  panel = createHardwarePanel(ctx);
  return h('div.page', {}, h('div.page-head', {}, h('h1.page-title', 'HAT 扩展板'),
    btn('前往风扇控制', { onClick: () => ctx.go('/fan') })), panel.el);
}
export function mount() { panel?.refresh(); }
export function unmount() { panel?.dispose(); panel = null; }
