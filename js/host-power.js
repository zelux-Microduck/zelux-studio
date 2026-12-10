/* 设置和驱动管理共用主控电源确认。同一时间只允许一个请求。 */
let pending = null;

export function dismissHostPower() {
  pending?.abort();
}

export function hostPowerClick(ctx, action) {
  const route = ctx.link.route;
  const label = action === 'reboot' ? '重启' : '关机';
  return async (event) => {
    const page = event.currentTarget.closest('.page');
    const currentPage = () => page?.isConnected && ctx.link.route === route;
    if (pending || !currentPage()) return;
    if (!ctx.link.online) {
      ctx.toast('主控未连接，请在连接恢复后操作。', 'warn');
      return;
    }
    const simulated = ctx.link.hello?.caps?.sim;
    if (simulated !== false) {
      ctx.toast(simulated === true ? '模拟模式不支持主控电源操作。' : '正在等待主控报告运行模式，请稍后操作。', 'warn');
      return;
    }
    const socket = ctx.link.ws;
    const confirmation = new AbortController();
    pending = confirmation;
    const unsubscribe = ctx.link.onStatus(status => {
      if (status !== 'open') confirmation.abort();
    });
    try {
      const ok = await ctx.confirm({
        title: label + '主控',
        message: label + '会中断机器人控制。请先停止运动，稳固支撑机体，再确认操作。',
        okText: label,
        danger: true,
        signal: confirmation.signal,
      });
      if (!ok || confirmation.signal.aborted || !currentPage() || !ctx.link.online || ctx.link.ws !== socket) return;
      const result = await ctx.cmd('sys.op', { op: action, confirm: true }, { timeout: 15000 });
      if (!currentPage()) return;
      if (result?.ok === true && result.accepted === true && result.action === action) {
        ctx.toast('主控系统已接受' + label + '请求。', 'ok', 6000);
      } else {
        ctx.toast('未收到系统接受' + label + '的确认，请检查主控状态。', 'warn', 6000);
      }
    } catch (err) {
      if (!currentPage()) return;
      if (err.code === 'offline' || err.code === 'timeout') {
        ctx.toast('未收到' + label + '回执，请检查主控状态。', 'warn', 6000);
      } else {
        ctx.toastError(err);
      }
    } finally {
      unsubscribe();
      pending = null;
    }
  };
}
