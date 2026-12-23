/** 通用 UI 组件：toast、确认/结果对话框、按钮、状态标签。 */
import { h, type Child } from './dom';
import { STATE_LABEL } from './format';

export type ToastType = 'success' | 'error' | 'info';

// ---------- Toast ----------

export function toast(message: string, type: ToastType = 'info', timeoutMs = 4000): void {
  const host = document.getElementById('toasts');
  if (!host) {
    console.log(`[toast:${type}] ${message}`);
    return;
  }
  let timer = 0;
  const el = h(
    'div',
    { class: `toast toast-${type}`, role: type === 'error' ? 'alert' : 'status' },
    h('span', null, message),
    h('button', { class: 'toast-close', type: 'button', 'aria-label': '关闭', onClick: () => dismiss() }, '×'),
  );
  const dismiss = () => {
    window.clearTimeout(timer);
    el.classList.add('leaving');
    window.setTimeout(() => el.remove(), 220);
  };
  timer = window.setTimeout(dismiss, timeoutMs);
  host.appendChild(el);
}

/** 把任意异常转成可展示的中文消息（ApiError → 后端的 error.message）。 */
export function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  return String(e);
}

// ---------- 按钮 ----------

export interface BtnOptions {
  variant?: 'default' | 'primary' | 'danger' | 'ghost';
  size?: 'sm' | 'md';
  type?: 'button' | 'submit';
  disabled?: boolean;
  title?: string;
  onClick?: (e: MouseEvent) => void;
}

export function btn(label: string, opts: BtnOptions = {}): HTMLButtonElement {
  const cls = ['btn'];
  if (opts.variant && opts.variant !== 'default') cls.push(`btn-${opts.variant}`);
  if (opts.size === 'sm') cls.push('btn-sm');
  return h(
    'button',
    {
      class: cls.join(' '),
      type: opts.type ?? 'button',
      disabled: opts.disabled ?? false,
      title: opts.title,
      onClick: opts.onClick,
    },
    label,
  ) as HTMLButtonElement;
}

// ---------- 状态标签 ----------

/** 运行状态 → 彩色标签（none/running/success/partial/failed/needs_relogin）。 */
export function stateChip(state: string, label?: string): HTMLElement {
  const key = STATE_LABEL[state] !== undefined ? state : 'none';
  return h('span', { class: `chip chip-${key}` }, label ?? STATE_LABEL[key] ?? state);
}

// ---------- 对话框 ----------

function supportsDialog(): boolean {
  return typeof HTMLDialogElement !== 'undefined' && typeof HTMLDialogElement.prototype.showModal === 'function';
}

/** 打开一个模态框；点背景或 Esc 关闭。返回的 <dialog> 可调用 close()。 */
export function openDialog(title: string, body: Node, actions: Node[] = []): HTMLDialogElement {
  const dialog = h(
    'dialog',
    { class: 'modal', 'aria-label': title },
    h(
      'div',
      { class: 'modal-head' },
      h('h2', null, title),
      h('button', { class: 'close-btn', type: 'button', 'aria-label': '关闭', onClick: () => dialog.close() }, '×'),
    ),
    h('div', { class: 'modal-body' }, body),
    actions.length ? h('div', { class: 'modal-foot' }, ...actions) : null,
  );
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => dialog.remove());
  document.body.appendChild(dialog);
  dialog.showModal();
  return dialog;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

/** 确认框；返回 Promise<boolean>。不支持 <dialog> 的旧浏览器退化为 window.confirm。 */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  if (!supportsDialog()) return Promise.resolve(window.confirm(`${opts.title}\n${opts.message}`));
  return new Promise((resolve) => {
    let settled = false;
    const close = (result: boolean) => {
      if (settled) return;
      settled = true;
      dialog.close();
      resolve(result);
    };
    const dialog = openDialog(opts.title, h('p', { class: 'modal-text', style: { margin: 0 } }, opts.message), [
      btn(opts.cancelText ?? '取消', { onClick: () => close(false) }),
      btn(opts.confirmText ?? '确定', { variant: opts.danger ? 'danger' : 'primary', onClick: () => close(true) }),
    ]);
    dialog.addEventListener('close', () => {
      if (!settled) {
        settled = true;
        resolve(false);
      }
    });
  });
}

/** 结果对话框：以 <dl> 列出键值。 */
export function resultList(rows: Array<[string, Node | string]>): HTMLElement {
  return h(
    'dl',
    { class: 'result-list' },
    rows.flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)]),
  );
}

// ---------- 右侧抽屉 ----------

export interface DrawerHandle {
  readonly panel: HTMLElement;
  close(): void;
}

/**
 * 右侧抽屉（表单编辑用）：遮罩、Esc 关闭、页面锁定滚动。
 * 返回句柄；`onClose` 在抽屉关闭（含页面卸载时主动关闭）后调用，用于清理页面持有的引用。
 */
export function openDrawer(title: string, body: Node, footer: Node[], onClose?: () => void): DrawerHandle {
  const backdrop = h('div', { class: 'drawer-backdrop' });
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
    onClose?.();
  };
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
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };
  backdrop.addEventListener('click', () => close());
  document.body.append(backdrop, panel);
  document.body.classList.add('no-scroll');
  requestAnimationFrame(() => {
    backdrop.classList.add('open');
    panel.classList.add('open');
  });
  document.addEventListener('keydown', onKey);
  return { panel, close };
}

// ---------- 页面骨架 ----------

export function pageHead(title: string, subtitle?: string, ...actions: Child[]): HTMLElement {
  return h(
    'div',
    { class: 'page-head' },
    h('div', null, h('h1', null, title), subtitle ? h('p', { class: 'muted' }, subtitle) : null),
    actions.length ? h('div', { class: 'toolbar' }, ...actions) : null,
  );
}

/** 表单字段包装：标签 + 控件 + 提示。 */
export function field(labelText: string, control: Node, hint?: string, required = false): HTMLElement {
  return h(
    'div',
    { class: 'field' },
    h('label', null, labelText, required ? h('span', { class: 'req' }, '*') : null),
    control,
    hint ? h('div', { class: 'hint' }, hint) : null,
  );
}
