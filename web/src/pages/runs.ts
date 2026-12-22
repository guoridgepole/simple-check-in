/** 记录：运行记录表格（按账号筛选、limit 分页、点击展开步骤明细，运行中的记录自动刷新）。 */
import { listAccounts, listRuns, type Account, type Run, type RunStep } from '../api';
import { h } from '../dom';
import { fmtDateTime, runDuration, STEP_LABEL, STEP_STATE_LABEL, TRIGGER_LABEL, KIND_FALLBACK } from '../format';
import { btn, errorMessage, pageHead, stateChip, toast } from '../ui';
import type { Page } from '../router';

const PAGE_SIZES = [20, 50, 100];
const POLL_MS = 5000;

const COLUMNS = ['时间', '账号', '类型', '触发', '结果', '耗时', '摘要'];

export const runsPage: Page = {
  mount(root) {
    let runs: Run[] = [];
    let accounts: Account[] = [];
    let accountId = '';
    let pageSize = 50;
    let limit = pageSize;
    let loading = false;
    let disposed = false;
    let pollTimer = 0;
    const expanded = new Set<string>();

    const accountSelect = h('select', {
      class: 'select',
      style: { width: 'auto', minWidth: '140px' },
      onChange: () => {
        accountId = accountSelect.value;
        limit = pageSize;
        void load();
      },
    });
    const sizeSelect = h(
      'select',
      {
        class: 'select',
        style: { width: 'auto' },
        onChange: () => {
          pageSize = Number(sizeSelect.value);
          limit = pageSize;
          void load();
        },
      },
      PAGE_SIZES.map((n) => h('option', { value: String(n), selected: n === pageSize }, `每页 ${n} 条`)),
    );
    const refreshBtn = btn('刷新', { variant: 'ghost', onClick: () => void load() });
    const tbody = h('tbody');
    const tableCard = h(
      'div',
      { class: 'card table-wrap' },
      h(
        'table',
        { class: 'table' },
        h(
          'thead',
          null,
          h('tr', null, h('th', { class: 'num', style: { width: '1%' } }, ''), COLUMNS.map((c) => h('th', null, c))),
        ),
        tbody,
      ),
      h(
        'div',
        { class: 'pager' },
        h('span', { 'aria-live': 'polite' }, loading ? '加载中…' : ''),
        loading ? null : btn('加载更多', { size: 'sm', onClick: () => void loadMore() }),
      ),
    );

    root.append(pageHead('记录', '每次签到的步骤级记录；点击行展开明细', accountSelect, sizeSelect, refreshBtn), tableCard);

    const pagerInfo = tableCard.querySelector('.pager span') as HTMLElement;
    const moreBtn = tableCard.querySelector('.pager button') as HTMLButtonElement;

    function renderAccountOptions() {
      const current = accountId;
      accountSelect.replaceChildren(h('option', { value: '' }, '全部账号'), ...accounts.map((a) => h('option', { value: a.id }, a.name)));
      accountSelect.value = accounts.some((a) => a.id === current) ? current : '';
      accountId = accountSelect.value;
    }

    function toggle(id: string) {
      if (expanded.has(id)) expanded.delete(id);
      else expanded.add(id);
      render();
    }

    function render() {
      tbody.replaceChildren();
      if (runs.length === 0) {
        tbody.append(h('tr', null, h('td', { colspan: String(COLUMNS.length + 1), class: 'empty' }, '没有符合条件的运行记录')));
      }
      for (const run of runs) {
        const isOpen = expanded.has(run.id);
        const row = h(
          'tr',
          {
            class: `clickable${isOpen ? ' expanded' : ''}${run.state === 'running' ? ' running-row' : ''}`,
            onClick: () => toggle(run.id),
          },
          h('td', null, h('span', { class: 'chevron', 'aria-hidden': 'true' })),
          h('td', { class: 'mono' }, fmtDateTime(run.started_at)),
          h('td', null, run.account_name),
          h('td', null, h('span', { class: 'tag' }, run.kind_label ?? KIND_FALLBACK[run.kind] ?? run.kind)),
          h('td', null, TRIGGER_LABEL[run.trigger] ?? run.trigger),
          h('td', null, stateChip(run.state)),
          h('td', { class: 'mono' }, runDuration(run.started_at, run.finished_at)),
          h('td', { class: 'wrap-any' }, run.summary),
        );
        tbody.append(row);
        if (isOpen) tbody.append(h('tr', { class: 'detail-row' }, h('td', { colspan: String(COLUMNS.length + 1) }, detail(run))));
      }
      const hasMore = runs.length >= limit;
      moreBtn.classList.toggle('hidden', !hasMore);
      pagerInfo.textContent = hasMore ? `已显示 ${runs.length} 条，可能还有更多` : `共 ${runs.length} 条`;
      schedulePoll();
    }

    function detail(run: Run): HTMLElement {
      const meta = h('dl', { class: 'kv-list' },
        h('dt', null, '日期'), h('dd', { class: 'mono' }, run.date),
        h('dt', null, '开始'), h('dd', { class: 'mono' }, fmtDateTime(run.started_at)),
        h('dt', null, '结束'), h('dd', { class: 'mono' }, fmtDateTime(run.finished_at)),
        h('dt', null, '记录 ID'), h('dd', { class: 'mono' }, run.id),
      );
      if (run.steps.length === 0) {
        return h('div', { class: 'detail-box' }, meta, h('p', { class: 'muted' }, run.state === 'running' ? '正在执行，步骤完成后显示明细…' : '没有步骤记录'));
      }
      return h(
        'div',
        { class: 'detail-box' },
        meta,
        h(
          'table',
          { class: 'steps' },
          h(
            'thead',
            null,
            h('tr', null, ['步骤', '状态', 'HTTP', 'error_code', '说明', '用时'].map((c) => h('th', null, c))),
          ),
          h('tbody', null, ...run.steps.map(renderStep)),
        ),
      );
    }

    function renderStep(s: RunStep): HTMLElement {
      const stateKey = STEP_STATE_LABEL[s.state] ? s.state : 'skipped';
      return h(
        'tr',
        null,
        h('td', null, h('span', { title: s.name }, STEP_LABEL[s.name] ?? s.name), h('span', { class: 'muted mono', style: { fontSize: '11px', marginLeft: '6px' } }, s.name)),
        h('td', null, h('span', { class: `step-state ${stateKey}` }, STEP_STATE_LABEL[stateKey])),
        h('td', { class: 'mono' }, s.http_status === null || s.http_status === undefined ? '—' : String(s.http_status)),
        h('td', { class: 'mono' }, s.error_code === null || s.error_code === undefined ? '—' : String(s.error_code)),
        h('td', { class: 'wrap-any' }, s.message || '—'),
        h('td', { class: 'mono' }, runDuration(s.started_at, s.finished_at)),
      );
    }

    function schedulePoll() {
      window.clearTimeout(pollTimer);
      if (disposed || !runs.some((r) => r.state === 'running')) return;
      pollTimer = window.setTimeout(() => void load(true), POLL_MS);
    }

    async function load(quiet = false) {
      if (loading || disposed) return;
      loading = true;
      if (!quiet) {
        pagerInfo.textContent = '加载中…';
        moreBtn.disabled = true;
      }
      try {
        const [list, accs] = await Promise.all([
          listRuns({ account: accountId || undefined, limit }),
          accounts.length ? Promise.resolve(accounts) : listAccounts(),
        ]);
        if (disposed) return;
        runs = list;
        accounts = accs;
        renderAccountOptions();
        render();
      } catch (e) {
        if (!disposed) toast(`加载记录失败：${errorMessage(e)}`, 'error');
        schedulePoll();
      } finally {
        loading = false;
        moreBtn.disabled = false;
      }
    }

    function loadMore() {
      limit += pageSize;
      void load();
    }

    void load();
    return () => {
      disposed = true;
      window.clearTimeout(pollTimer);
    };
  },
};
