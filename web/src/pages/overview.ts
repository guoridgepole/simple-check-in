/** 总览：服务时间、下次全局执行、每账号今日状态（每 5 秒轮询 GET /api/status）。 */
import { runAccount, getStatus, type StatusAccount } from '../api';
import { h } from '../dom';
import { fmtDateTime, humanDuration } from '../format';
import { btn, errorMessage, stateChip, toast } from '../ui';
import type { Page } from '../router';

const POLL_MS = 5000;

export const overviewPage: Page = {
  mount(root) {
    const clock = h('span', { class: 'stat-value mono' }, '—');
    const uptime = h('span', { class: 'stat-value' }, '—');
    const nextGlobal = h('span', { class: 'stat-value mono' }, '—');
    const enabledCount = h('span', { class: 'stat-value' }, '—');
    const errorBar = h('div', { class: 'alert alert-error hidden', role: 'alert' });
    const cards = h('div', { class: 'card-grid' });

    root.append(
      h(
        'div',
        { class: 'page-head' },
        h('div', null, h('h1', null, '总览'), h('p', { class: 'muted' }, `每 ${POLL_MS / 1000} 秒自动刷新`)),
        btn('立即刷新', { variant: 'ghost', onClick: () => void load() }),
      ),
      h(
        'div',
        { class: 'stat-grid' },
        stat('服务时间', clock),
        stat('运行时长', uptime),
        stat('下次全局执行', nextGlobal),
        stat('启用账号', enabledCount),
      ),
      errorBar,
      cards,
    );

    // 服务时钟：用最近一次响应的 server_time 校准本地时钟，每秒走字。
    let serverOffset: number | null = null;
    let inflight = false;
    let disposed = false;

    const tick = () => {
      if (serverOffset !== null) clock.textContent = fmtDateTime(Date.now() / 1000 + serverOffset);
    };

    function renderCards(list: StatusAccount[]) {
      cards.replaceChildren();
      if (list.length === 0) {
        cards.append(
          h(
            'div',
            { class: 'card empty' },
            h('p', null, '还没有账号'),
            h('a', { class: 'btn btn-primary', href: '#/accounts' }, '去添加账号'),
          ),
        );
        return;
      }
      for (const a of list) {
        const chip = stateChip(a.today.state);
        const nextText =
          a.next_run_at !== null && a.next_run_at !== undefined
            ? fmtDateTime(a.next_run_at)
            : a.enabled
              ? '暂停（需重新登录）'
              : '已禁用';
        const runBtn = btn('立即签到', {
          size: 'sm',
          onClick: () => void runNow(a),
        });
        cards.append(
          h(
            'div',
            { class: `card account-card${a.needs_relogin ? ' card-warn' : ''}` },
            h(
              'div',
              { class: 'card-head' },
              h('h3', { class: 'card-title' }, h('a', { href: '#/accounts' }, a.name), h('span', { class: 'tag' }, a.kind_label ?? a.kind), !a.enabled ? h('span', { class: 'tag' }, '已禁用') : null),
              chip,
            ),
            h(
              'div',
              { class: 'metrics' },
              metric('连续天数', a.today.daily_num),
              metric('金币', a.today.cgold),
              metric('碎银', a.today.silver),
            ),
            h('p', { class: 'muted summary' }, a.today.summary || (a.today.state === 'none' ? '今日尚未执行' : '')),
            h(
              'dl',
              { class: 'kv-list' },
              h('dt', null, '今日'),
              h('dd', null, `${a.today.date} · ${a.today.state === 'running' ? '执行中' : chip.textContent}`),
              h('dt', null, '下次执行'),
              h('dd', { class: 'mono' }, nextText),
            ),
            a.needs_relogin
              ? h('div', { class: 'alert alert-warn' }, '登录态失效，请到「账号」页更新 Cookie 后再测试连接')
              : null,
            a.enabled ? h('div', { class: 'card-actions' }, runBtn) : null,
          ),
        );
      }
    }

    async function runNow(a: StatusAccount) {
      try {
        await runAccount(a.id);
        toast(`已为「${a.name}」加入签到队列`, 'success');
        await load();
      } catch (e) {
        toast(errorMessage(e), 'error');
      }
    }

    async function load() {
      if (inflight || disposed) return;
      inflight = true;
      try {
        const s = await getStatus();
        if (disposed) return;
        serverOffset = s.server_time - Date.now() / 1000;
        tick();
        uptime.textContent = humanDuration(s.uptime_sec);
        nextGlobal.textContent = fmtDateTime(s.next_run_at);
        enabledCount.textContent = `${s.accounts.filter((a) => a.enabled).length} / ${s.accounts.length}`;
        errorBar.classList.add('hidden');
        renderCards(s.accounts);
      } catch (e) {
        if (disposed) return;
        errorBar.textContent = `无法获取服务状态：${errorMessage(e)}`;
        errorBar.classList.remove('hidden');
      } finally {
        inflight = false;
      }
    }

    void load();
    const pollTimer = window.setInterval(() => void load(), POLL_MS);
    const clockTimer = window.setInterval(tick, 1000);
    return () => {
      disposed = true;
      window.clearInterval(pollTimer);
      window.clearInterval(clockTimer);
    };
  },
};

function stat(label: string, value: Node): HTMLElement {
  return h('div', { class: 'stat' }, h('div', { class: 'stat-label' }, label), value);
}

function metric(label: string, value: number | null | undefined): HTMLElement {
  return h(
    'div',
    { class: 'metric' },
    h('div', { class: 'metric-label' }, label),
    h('div', { class: 'metric-value' }, value === null || value === undefined ? '—' : String(value)),
  );
}
