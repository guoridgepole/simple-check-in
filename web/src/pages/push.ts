/** 推送：渠道列表 + 新增/编辑抽屉（字段由 GET /api/push 动态声明）+ 测试/删除。 */
import {
  createPushChannel,
  deletePushChannel,
  getPush,
  testPushChannel,
  updatePushChannel,
  type PushChannel,
  type PushChannelInput,
  type PushEvent,
  type PushField,
  type PushKind,
  type PushTestResult,
} from '../api';
import { h } from '../dom';
import { btn, confirmDialog, errorMessage, field, openDialog, openDrawer, pageHead, resultList, stateChip, toast } from '../ui';
import type { Page } from '../router';

const EVENTS: Array<{ event: PushEvent; label: string }> = [
  { event: 'success', label: '签到成功' },
  { event: 'partial', label: '部分成功' },
  { event: 'failed', label: '签到失败' },
  { event: 'needs_relogin', label: '需重新登录' },
];

const EVENT_LABEL: Record<string, string> = {
  success: '签到成功',
  partial: '部分成功',
  failed: '签到失败',
  needs_relogin: '需重新登录',
};

export const pushPage: Page = {
  mount(root) {
    let kinds: PushKind[] = [];
    let channels: PushChannel[] = [];
    let loading = false;
    let disposed = false;
    let closeDrawer: (() => void) | undefined;
    const busy = new Set<string>();

    const listHost = h('div', { class: 'card-grid' });
    const refreshBtn = btn('刷新', { variant: 'ghost', onClick: () => void reload() });
    const newBtn = btn('新增推送', { variant: 'primary', onClick: () => openForm(null) });

    root.append(
      pageHead('推送', '签到结果推送到外部渠道；目前支持钉钉机器人，更多推送方式可按字段声明扩展', refreshBtn, newBtn),
      listHost,
      h(
        'p',
        { class: 'muted', style: { fontSize: '12px', marginTop: '8px' } },
        'Webhook 与密钥保存后仅显示末 4 位；编辑时留空表示保持不变。每次签到结束后按勾选的事件推送，测试按钮会立即发送一条测试消息。',
      ),
    );

    async function reload() {
      if (loading || disposed) return;
      loading = true;
      refreshBtn.disabled = true;
      try {
        const res = await getPush();
        if (disposed) return;
        kinds = res.kinds;
        channels = res.channels;
        render();
      } catch (e) {
        if (!disposed) toast(`加载推送配置失败：${errorMessage(e)}`, 'error');
      } finally {
        loading = false;
        refreshBtn.disabled = false;
      }
    }

    function render() {
      listHost.replaceChildren();
      if (channels.length === 0) {
        listHost.append(
          h(
            'div',
            { class: 'card', style: { gridColumn: '1 / -1' } },
            h('div', { class: 'empty' }, h('p', null, '还没有推送渠道'), h('p', { class: 'muted', style: { fontSize: '12px', margin: '0' } }, '点击右上角「新增推送」配置钉钉机器人。')),
          ),
        );
        return;
      }
      for (const ch of channels) listHost.append(renderCard(ch));
    }

    function kindOf(kind: string): PushKind | undefined {
      return kinds.find((k) => k.kind === kind);
    }

    function fieldLabel(kind: string, key: string): string {
      return kindOf(kind)?.fields.find((f) => f.key === key)?.label ?? key;
    }

    function renderCard(ch: PushChannel) {
      const isBusy = busy.has(ch.id);
      const kindLabel = ch.kind_label ?? kindOf(ch.kind)?.label ?? ch.kind;
      const configRows = Object.entries(ch.config).flatMap(([key, value]) => [
        h('dt', null, fieldLabel(ch.kind, key)),
        h('dd', { class: 'mono' }, value || h('span', { class: 'muted' }, '未设置')),
      ]);
      const card = h(
        'div',
        { class: 'card' },
        h(
          'div',
          { class: 'card-head' },
          h('div', null, h('h2', { class: 'card-title' }, ch.name), h('div', { class: 'muted', style: { fontSize: '12px' } }, kindLabel)),
          h('span', { class: `tag${ch.enabled ? '' : ' muted'}` }, ch.enabled ? '已启用' : '已停用'),
        ),
        h(
          'dl',
          { class: 'kv-list' },
          h('dt', null, '事件'),
          h('dd', null, ch.events.length ? h('span', { class: 'checkbox-row' }, ...ch.events.map((e) => h('span', { class: 'tag' }, EVENT_LABEL[e] ?? e))) : h('span', { class: 'muted' }, '未选择')),
          ...configRows,
        ),
        h(
          'div',
          { class: 'card-actions' },
          btn('测试', { size: 'sm', disabled: isBusy, onClick: () => void doTest(ch) }),
          btn('编辑', { size: 'sm', variant: 'ghost', disabled: isBusy, onClick: () => openForm(ch) }),
          btn('删除', { size: 'sm', variant: 'danger', disabled: isBusy, onClick: () => void doDelete(ch) }),
        ),
      );
      return card;
    }

    function setBusy(id: string, on: boolean) {
      if (on) busy.add(id);
      else busy.delete(id);
      if (!disposed) render();
    }

    function showTestResult(ch: PushChannel, r: PushTestResult) {
      const body = resultList([
        ['结果', stateChip(r.ok ? 'success' : 'failed', r.ok ? '发送成功' : '发送失败')],
        ['说明', r.message || '—'],
      ]);
      let dialog: HTMLDialogElement;
      const closeBtn = btn('关闭', { variant: 'primary', onClick: () => dialog.close() });
      dialog = openDialog(`测试推送：${ch.name}`, body, [closeBtn]);
    }

    async function doTest(ch: PushChannel) {
      setBusy(ch.id, true);
      toast(`正在向「${ch.name}」发送测试消息…`, 'info', 2000);
      try {
        const r = await testPushChannel(ch.id);
        showTestResult(ch, r);
      } catch (e) {
        toast(`测试「${ch.name}」失败：${errorMessage(e)}`, 'error');
      } finally {
        setBusy(ch.id, false);
      }
    }

    async function doDelete(ch: PushChannel) {
      const yes = await confirmDialog({
        title: `删除推送渠道「${ch.name}」？`,
        message: '将删除该渠道的 Webhook 与密钥配置，之后的签到结果不再推送到该渠道。此操作不可撤销。',
        confirmText: '删除',
        danger: true,
      });
      if (!yes) return;
      setBusy(ch.id, true);
      try {
        await deletePushChannel(ch.id);
        toast(`推送渠道「${ch.name}」已删除`, 'success');
        await reload();
      } catch (e) {
        toast(errorMessage(e), 'error');
      } finally {
        setBusy(ch.id, false);
      }
    }

    function toggleMask(input: HTMLElement, button: HTMLButtonElement) {
      const masked = input.classList.toggle('masked');
      button.textContent = masked ? '显示' : '隐藏';
    }

    function openForm(editing: PushChannel | null) {
      closeDrawer?.();
      if (!editing && kinds.length === 0) {
        toast('暂无可用推送方式，请刷新后重试', 'error');
        return;
      }
      const initialKind = editing ? editing.kind : (kinds[0]?.kind ?? '');
      const nameInput = h('input', {
        class: 'input',
        value: editing ? editing.name : '',
        maxLength: 64,
        required: true,
        placeholder: '例如：运维群',
        autocomplete: 'off',
      }) as HTMLInputElement;
      const enabledInput = h('input', { type: 'checkbox', checked: editing ? editing.enabled : true }) as HTMLInputElement;
      const kindSelect = h(
        'select',
        { class: 'input', disabled: editing !== null },
        ...kinds.map((k) => h('option', { value: k.kind, selected: k.kind === initialKind }, k.label)),
      ) as HTMLSelectElement;
      kindSelect.value = initialKind;
      const kindField = editing
        ? h(
            'div',
            { class: 'field' },
            h('span', { class: 'field-label' }, '推送方式'),
            h('div', { class: 'input', style: { color: 'var(--muted)' } }, editing.kind_label ?? kindOf(editing.kind)?.label ?? editing.kind),
          )
        : field('推送方式', kindSelect, '更多推送方式将陆续支持；创建后不可更改。');

      const eventInputs = new Map<PushEvent, HTMLInputElement>();
      const eventRow = h(
        'div',
        { class: 'checkbox-row' },
        ...EVENTS.map(({ event, label }) => {
          const input = h('input', {
            type: 'checkbox',
            checked: editing ? editing.events.includes(event) : true,
          }) as HTMLInputElement;
          eventInputs.set(event, input);
          return h('label', { class: 'checkbox' }, input, label);
        }),
      );

      interface FieldControl {
        spec: PushField;
        input: HTMLInputElement;
        clear: HTMLInputElement | null;
      }
      let controls: FieldControl[] = [];
      const fieldsHost = h('div');

      function renderProviderFields() {
        controls = [];
        fieldsHost.replaceChildren();
        const kind = kindOf(editing ? editing.kind : kindSelect.value);
        if (!kind) return;
        for (const spec of kind.fields) {
          const current = editing ? (editing.config[spec.key] ?? '') : '';
          const input = h('input', {
            class: 'input mono masked',
            type: 'text',
            value: '',
            placeholder: spec.placeholder,
            autocomplete: 'off',
            spellcheck: 'false',
          }) as HTMLInputElement;
          const toggle = btn('显示', { size: 'sm', variant: 'ghost', onClick: () => toggleMask(input, toggle) });
          const hint = current
            ? `当前：${current}。留空保持不变。${spec.hint}`
            : `${spec.required ? '必填。' : '可选。'}${spec.hint}`;
          let clearInput: HTMLInputElement | null = null;
          if (current && !spec.required) {
            clearInput = h('input', { type: 'checkbox' }) as HTMLInputElement;
            clearInput.addEventListener('change', () => {
              if (clearInput) {
                if (clearInput.checked) input.value = '';
                input.disabled = clearInput.checked;
              }
            });
          }
          controls.push({ spec, input, clear: clearInput });
          fieldsHost.append(
            h(
              'div',
              null,
              field(spec.label, input, hint, spec.required && !current),
              h(
                'div',
                { class: 'input-row', style: { marginTop: '-6px', marginBottom: '14px' } },
                toggle,
                clearInput ? h('label', { class: 'checkbox' }, clearInput, '清除已保存的值') : null,
              ),
            ),
          );
        }
      }

      kindSelect.addEventListener('change', () => renderProviderFields());
      renderProviderFields();

      let form: HTMLFormElement;
      const cancelBtn = btn('取消', { onClick: () => close() });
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
            h('span', null, '参与推送'),
          ),
        ),
        h(
          'div',
          { class: 'field' },
          h('span', { class: 'field-label' }, '推送事件'),
          eventRow,
          h('div', { class: 'hint' }, '勾选需要推送的运行结果；至少选择一个。'),
        ),
        fieldsHost,
      );

      async function submit() {
        const name = nameInput.value.trim();
        if (!name) {
          toast('请填写推送渠道名称', 'error');
          nameInput.focus();
          return;
        }
        const events = EVENTS.map((e) => e.event).filter((ev) => eventInputs.get(ev)?.checked === true);
        if (events.length === 0) {
          toast('至少选择一个推送事件', 'error');
          return;
        }
        const config: Record<string, string> = {};
        const clearFields: string[] = [];
        for (const c of controls) {
          if (c.clear?.checked) {
            clearFields.push(c.spec.key);
            continue;
          }
          const value = c.input.value.trim();
          if (!editing && c.spec.required && !value) {
            toast(`请填写${c.spec.label}`, 'error');
            c.input.focus();
            return;
          }
          if (value && !value.startsWith('****')) config[c.spec.key] = value;
        }
        const input: PushChannelInput = { name, enabled: enabledInput.checked, events, config };
        if (!editing) input.kind = kindSelect.value;
        if (editing && clearFields.length) input.clear_fields = clearFields;

        saveBtn.disabled = true;
        try {
          const saved = editing ? await updatePushChannel(editing.id, input) : await createPushChannel(input);
          toast(editing ? `推送渠道「${saved.name}」已更新` : `推送渠道「${saved.name}」已创建`, 'success');
          close();
          await reload();
        } catch (e) {
          toast(errorMessage(e), 'error');
        } finally {
          saveBtn.disabled = false;
        }
      }

      const drawer = openDrawer(editing ? '编辑推送渠道' : '新增推送渠道', form, [cancelBtn, saveBtn], () => {
        closeDrawer = undefined;
      });
      const close = () => drawer.close();
      closeDrawer = close;
      window.setTimeout(() => nameInput.focus(), 60);
    }

    void reload();
    return () => {
      disposed = true;
      closeDrawer?.();
    };
  },
};
