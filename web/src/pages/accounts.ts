/** 账号：列表 + 新增/编辑抽屉（Cookie/sk 遮罩、规则覆盖）+ 测试连接 / 立即签到 / 删除。 */
import {
  createAccount,
  deleteAccount,
  getRules,
  listAccounts,
  runAccount,
  testAccount,
  updateAccount,
  type Account,
  type AccountInput,
  type Rule,
  type TestResult,
 listKinds } from '../api';
import { createRuleForm } from '../components/rule-form';
import { h } from '../dom';
import { fmtDateTime, KIND_FALLBACK } from '../format';
import { btn, confirmDialog, errorMessage, field, openDialog, pageHead, resultList, stateChip, toast } from '../ui';
import type { Page } from '../router';

const COLUMNS = ['名称', '类型', '启用', 'Cookie', 'sk', '今日状态', '下次执行', '操作'];

export const accountsPage: Page = {
  mount(root) {
    let accounts: Account[] = [];
    let defaultRule: Rule | null = null;
    let loading = false;
    let disposed = false;
    let pollTimer = 0;
    const busy = new Set<string>();
    let closeDrawer: (() => void) | undefined;

    const tbody = h('tbody');
    const refreshBtn = btn('刷新', { variant: 'ghost', onClick: () => void reload() });
    const newBtn = btn('新增账号', { variant: 'primary', onClick: () => openForm(null) });
    const tableCard = h(
      'div',
      { class: 'card table-wrap' },
      h(
        'table',
        { class: 'table' },
        h('thead', null, h('tr', null, COLUMNS.map((c) => h('th', null, c)))),
        tbody,
      ),
    );

    root.append(
      pageHead('账号', '管理各签到类型的账号凭据、启用状态与规则覆盖', refreshBtn, newBtn),
      tableCard,
      h(
        'p',
        { class: 'muted', style: { fontSize: '12px', marginTop: '8px' } },
        'Cookie 与 sk 保存后仅显示末 4 位；编辑时留空表示保持不变。"测试连接"只调用 show_view_v2，不会签到。',
      ),
    );

    void getRules()
      .then((r) => {
        defaultRule = r.default;
      })
      .catch(() => {});

    async function reload() {
      if (loading || disposed) return;
      loading = true;
      refreshBtn.disabled = true;
      try {
        accounts = await listAccounts();
        if (!disposed) render();
      } catch (e) {
        toast(`加载账号失败：${errorMessage(e)}`, 'error');
      } finally {
        loading = false;
        refreshBtn.disabled = false;
      }
    }

    function render() {
      // 有账号正在运行时每 3 秒刷新，直到结束
      window.clearTimeout(pollTimer);
      if (!disposed && accounts.some((a) => a.today.state === 'running')) {
        pollTimer = window.setTimeout(() => void reload(), 3000);
      }
      tbody.replaceChildren();
      if (accounts.length === 0) {
        tbody.append(
          h('tr', null, h('td', { colspan: String(COLUMNS.length), class: 'empty' }, '还没有账号，点击右上角「新增账号」开始。')),
        );
        return;
      }
      for (const a of accounts) tbody.append(renderRow(a));
    }

    function renderRow(a: Account) {
      const isBusy = busy.has(a.id);
      const isRunning = a.today.state === 'running';
      return h(
        'tr',
        null,
        h('td', null, h('strong', null, a.name)),
        h('td', null, h('span', { class: 'tag' }, a.kind_label ?? KIND_FALLBACK[a.kind] ?? a.kind)),
        h('td', { class: a.enabled ? '' : 'muted' }, a.enabled ? '是' : '否'),
        h('td', { class: 'mono' }, a.cookie_masked || h('span', { class: 'muted' }, '未设置')),
        h('td', { class: 'mono' }, a.has_sk ? a.sk_masked : h('span', { class: 'muted' }, '未设置')),
        h(
          'td',
          null,
          stateChip(a.today.state),
          a.needs_relogin && a.today.state !== 'needs_relogin'
            ? h('span', { class: 'tag tag-warn', style: { marginLeft: '6px' } }, '需重新登录')
            : null,
        ),
        h('td', { class: 'mono' }, fmtDateTime(a.next_run_at)),
          h(
            'td',
            { class: 'cell-actions' },
            btn('测试连接', { size: 'sm', disabled: isBusy, onClick: () => void doTest(a) }),
            btn('立即签到', { size: 'sm', disabled: isBusy || isRunning, title: isRunning ? '账号正在运行中' : undefined, onClick: () => void doRun(a) }),
            btn('编辑', { size: 'sm', variant: 'ghost', disabled: isBusy, onClick: () => openForm(a) }),
          btn('删除', { size: 'sm', variant: 'danger', disabled: isBusy, onClick: () => void doDelete(a) }),
        ),
      );
    }

    function setBusy(id: string, on: boolean) {
      if (on) busy.add(id);
      else busy.delete(id);
      if (!disposed) render();
    }

    async function doTest(a: Account) {
      setBusy(a.id, true);
      toast(`正在测试「${a.name}」的连接…`, 'info', 2000);
      try {
        const r = await testAccount(a.id);
        showTestResult(a, r);
        await reload();
      } catch (e) {
        toast(`测试「${a.name}」失败：${errorMessage(e)}`, 'error');
      } finally {
        setBusy(a.id, false);
      }
    }

    function showTestResult(a: Account, r: TestResult) {
      const resultChip = !r.ok
        ? stateChip('failed', '网络 / 代理错误')
        : r.logged_in
          ? stateChip('success', '登录有效')
          : stateChip('needs_relogin', '登录态失效');
      const body = resultList([
        ['结果', resultChip],
        ['说明', r.message || '—'],
        ['用户 ID', r.user_id ?? '—'],
        ['连续签到', r.card ? `${r.card.checkin_days} 天` : '—'],
        ['连续奖励', r.card ? (r.card.continue_reward ? '有' : '无') : '—'],
      ]);
      let dialog: HTMLDialogElement;
      const closeBtn = btn('关闭', { variant: 'primary', onClick: () => dialog.close() });
      dialog = openDialog(`测试连接：${a.name}`, body, [closeBtn]);
    }

    async function doRun(a: Account) {
      setBusy(a.id, true);
      try {
        await runAccount(a.id);
        toast(`已为「${a.name}」加入签到队列`, 'success');
        await reload();
      } catch (e) {
        toast(errorMessage(e), 'error');
      } finally {
        setBusy(a.id, false);
      }
    }

    async function doDelete(a: Account) {
      const yes = await confirmDialog({
        title: `删除账号「${a.name}」？`,
        message: '将删除该账号的 Cookie、sk 与规则覆盖，历史运行记录保留。此操作不可撤销。',
        confirmText: '删除',
        danger: true,
      });
      if (!yes) return;
      setBusy(a.id, true);
      try {
        await deleteAccount(a.id);
        toast(`账号「${a.name}」已删除`, 'success');
        await reload();
      } catch (e) {
        toast(errorMessage(e), 'error');
      } finally {
        setBusy(a.id, false);
      }
    }

    function toggleMask(input: HTMLElement, button: HTMLButtonElement) {
      const masked = input.classList.toggle('masked');
      button.textContent = masked ? '显示' : '隐藏';
    }

    function openForm(account: Account | null) {
      closeDrawer?.();
      const editing = account;

      const nameInput = h('input', {
        class: 'input',
        value: editing ? editing.name : '',
        maxLength: 64,
        required: true,
        placeholder: '例如：主账号',
        autocomplete: 'off',
      });
      const enabledInput = h('input', { type: 'checkbox', checked: editing ? editing.enabled : true });

      // 签到类型：创建时选择（V1 只有"什么值得买"），创建后不可更改
      let kindValue = 'smzdm';
      const kindSelect = h('select', { class: 'input', disabled: true }, h('option', { value: 'smzdm' }, '什么值得买'));
      const kindField = editing
        ? h('div', { class: 'field' }, h('span', { class: 'field-label' }, '签到类型'), h('div', { class: 'input', style: { color: 'var(--muted)' } }, editing.kind_label ?? KIND_FALLBACK[editing.kind] ?? editing.kind))
        : field('签到类型', kindSelect, '更多类型将陆续支持；类型创建后不可更改。');
      void listKinds()
        .then((kinds) => {
          if (!kinds.length) return;
          kindSelect.replaceChildren(...kinds.map((k) => h('option', { value: k.kind }, k.label)));
          kindSelect.disabled = kinds.length < 2;
          kindValue = kinds[0]!.kind;
        })
        .catch(() => undefined);
      kindSelect.addEventListener('change', () => (kindValue = kindSelect.value));

      const cookieInput = h('textarea', {
        class: 'input mono masked',
        rows: 4,
        placeholder: 'sess=...; smzdm_id=...',
        autocomplete: 'off',
        spellcheck: 'false',
      });
      const cookieToggle = btn('显示', { size: 'sm', variant: 'ghost', onClick: () => toggleMask(cookieInput, cookieToggle) });
      const cookieHint = editing
        ? `当前：${editing.cookie_masked || '未设置'}。留空保持不变；填入新值将覆盖。`
        : '必填。从 App 抓包获取，形如 sess=...; smzdm_id=...；保存后仅显示末 4 位。';

      const skInput = h('input', { class: 'input mono masked', type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: '可选' });
      const skToggle = btn('显示', { size: 'sm', variant: 'ghost', onClick: () => toggleMask(skInput, skToggle) });
      const skHint = editing && editing.has_sk ? `当前：${editing.sk_masked}。留空保持不变。` : '可选。用于 sk 签名，留空则不发送。';
      const clearSkInput = h('input', {
        type: 'checkbox',
        onChange: () => {
          skInput.disabled = clearSkInput.checked;
          if (clearSkInput.checked) skInput.value = '';
        },
      });

      const useDefaultRule = h('input', { type: 'checkbox', checked: editing ? editing.rule === null : true });
      const ruleForm = createRuleForm({ compact: true });
      if (editing?.rule) ruleForm.load(editing.rule);
      else if (defaultRule) ruleForm.load(defaultRule);
      const ruleWrap = h('div', { class: useDefaultRule.checked ? 'hidden' : '' }, ruleForm.el);
      useDefaultRule.addEventListener('change', () => {
        ruleWrap.classList.toggle('hidden', useDefaultRule.checked);
        if (!useDefaultRule.checked && defaultRule) ruleForm.load(defaultRule);
      });

      let form: HTMLFormElement;
      const cancelBtn = btn('取消', { onClick: () => close() });
      // 保存按钮位于表单外（抽屉底栏），用 requestSubmit() 触发表单校验与 submit 事件
      const saveBtn = btn('保存', { variant: 'primary', onClick: () => form.requestSubmit() });
      form = h(
        'form',
        {
          class: 'drawer-body',
          onSubmit: (e: Event) => {
            e.preventDefault();
            void submit();
          },
        },
        field('名称', nameInput, undefined, true),
        kindField,
        h(
          'div',
          { class: 'field' },
          h('span', { class: 'field-label' }, '启用'),
          h(
            'label',
            { class: 'switch' },
            enabledInput,
            h('span', { class: 'track', 'aria-hidden': 'true' }),
            h('span', null, '参与定时签到'),
          ),
        ),
        field(
          'Cookie',
          cookieInput,
          cookieHint,
          true,
        ),
        h('div', { class: 'input-row', style: { marginTop: '-6px', marginBottom: '14px' } }, cookieToggle),
        field('sk', skInput, skHint),
        h('div', { class: 'input-row', style: { marginTop: '-6px', marginBottom: '14px' } }, skToggle, editing && editing.has_sk ? h('label', { class: 'checkbox' }, clearSkInput, '清除已保存的 sk') : null),
        h(
          'div',
          { class: 'field' },
          h('label', { class: 'checkbox' }, useDefaultRule, '使用默认规则'),
          h('div', { class: 'hint' }, '不勾选则为此账号单独设置签到时间；留空保持不变。'),
          ruleWrap,
        ),
      );

      async function submit() {
        const name = nameInput.value.trim();
        if (!name) {
          toast('请填写账号名称', 'error');
          nameInput.focus();
          return;
        }
        const cookie = cookieInput.value.trim();
        if (!editing && !cookie) {
          toast('请填写 Cookie', 'error');
          cookieInput.focus();
          return;
        }
        let rule: Rule | null = null;
        if (!useDefaultRule.checked) {
          try {
            rule = ruleForm.read();
          } catch (e) {
            toast(errorMessage(e), 'error');
            return;
          }
        }
        const input: AccountInput = {
          name,
          kind: kindValue,
          enabled: enabledInput.checked,
          sk: skInput.value.trim(),
          rule,
          clear_sk: editing !== null && clearSkInput.checked,
        };
        if (cookie) input.cookie = cookie;

        saveBtn.disabled = true;
        try {
          const saved = editing ? await updateAccount(editing.id, input) : await createAccount(input);
          toast(editing ? `账号「${saved.name}」已更新` : `账号「${saved.name}」已创建`, 'success');
          close();
          await reload();
        } catch (e) {
          toast(errorMessage(e), 'error');
        } finally {
          saveBtn.disabled = false;
        }
      }

      const close = openDrawer(editing ? '编辑账号' : '新增账号', form, [cancelBtn, saveBtn], () => {
        closeDrawer = undefined;
      });
      window.setTimeout(() => nameInput.focus(), 60);
    }

    /**
     * 右侧抽屉。返回关闭函数；页面卸载时若抽屉仍打开会自动关闭。
     */
    function openDrawer(title: string, body: Node, footer: Node[], onClose: () => void): () => void {
      const backdrop = h('div', { class: 'drawer-backdrop' });
      const panel = h(
        'aside',
        { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        h(
          'div',
          { class: 'drawer-head' },
          h('h2', null, title),
          h('button', { class: 'close-btn', type: 'button', 'aria-label': '关闭', onClick: () => close() }, '×'),
        ),
        body,
        h('div', { class: 'drawer-foot' }, ...footer),
      );
      backdrop.addEventListener('click', () => close());
      document.body.append(backdrop, panel);
      document.body.classList.add('no-scroll');
      requestAnimationFrame(() => {
        backdrop.classList.add('open');
        panel.classList.add('open');
      });
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
        }
      };
      document.addEventListener('keydown', onKey);

      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        document.removeEventListener('keydown', onKey);
        backdrop.classList.remove('open');
        panel.classList.remove('open');
        document.body.classList.remove('no-scroll');
        window.setTimeout(() => {
          backdrop.remove();
          panel.remove();
        }, 220);
        onClose();
      };
      closeDrawer = close;
      return close;
    }

    void reload();
    return () => {
      disposed = true;
      window.clearTimeout(pollTimer);
      closeDrawer?.();
    };
  },
};
