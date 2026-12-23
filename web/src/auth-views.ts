/** 首次初始化、登录与公网访问受限页面。 */
import { login, setupAuth, type AuthState } from './api';
import { h } from './dom';
import { btn, errorMessage, field } from './ui';

interface LoginOptions {
  onDone: (state: AuthState) => void;
}

interface SetupOptions {
  /** 当前请求是否来自局域网/本机 */
  clientLan: boolean;
  onDone: (state: AuthState) => void;
}

function authShell(title: string, subtitle: string, form: HTMLElement): HTMLElement {
  return h(
    'div',
    { class: 'auth-wrap' },
    h(
      'div',
      { class: 'card auth-card' },
      h('div', { class: 'auth-head' }, h('h1', null, title), h('p', { class: 'muted' }, subtitle)),
      form,
    ),
  );
}

function errorBox(): HTMLElement {
  return h('div', { class: 'alert alert-error hidden', role: 'alert' });
}

function showError(box: HTMLElement, message: string): void {
  box.textContent = message;
  box.classList.remove('hidden');
}

function clearError(box: HTMLElement): void {
  box.textContent = '';
  box.classList.add('hidden');
}

/** 登录页：已初始化后每次打开页面都必须先输入用户名和密码。 */
export function renderLogin(root: HTMLElement, opts: LoginOptions): void {
  const username = h('input', {
    class: 'input',
    type: 'text',
    autocomplete: 'username',
    autocapitalize: 'off',
    spellcheck: 'false',
    placeholder: '用户名',
  }) as HTMLInputElement;
  const password = h('input', {
    class: 'input',
    type: 'password',
    autocomplete: 'current-password',
    placeholder: '密码',
  }) as HTMLInputElement;
  const error = errorBox();
  const submit = btn('登录', { variant: 'primary', type: 'submit' });
  let busy = false;

  const form = h(
    'form',
    {
      class: 'auth-form',
      onSubmit: (e: Event) => {
        e.preventDefault();
        void submitForm();
      },
    },
    error,
    field('用户名', username, undefined, true),
    field('密码', password, undefined, true),
    h('div', { class: 'card-actions auth-actions' }, submit),
  );

  async function submitForm(): Promise<void> {
    if (busy) return;
    const name = username.value.trim();
    const pass = password.value;
    if (!name || !pass) {
      showError(error, '必须输入用户名/密码');
      return;
    }
    busy = true;
    submit.disabled = true;
    clearError(error);
    try {
      const state = await login(name, pass);
      opts.onDone(state);
    } catch (e) {
      showError(error, errorMessage(e));
      password.select();
    } finally {
      busy = false;
      submit.disabled = false;
    }
  }

  root.replaceChildren(authShell('登录', '输入管理员用户名和密码后继续', form));
  username.focus();
}

/** 首次部署初始化页：必须设置管理员用户名和密码，禁止公网访问默认勾选。 */
export function renderSetup(root: HTMLElement, opts: SetupOptions): void {
  const username = h('input', {
    class: 'input',
    type: 'text',
    autocomplete: 'username',
    autocapitalize: 'off',
    spellcheck: 'false',
    placeholder: '用户名',
  }) as HTMLInputElement;
  const password = h('input', {
    class: 'input',
    type: 'password',
    autocomplete: 'new-password',
    placeholder: '密码',
  }) as HTMLInputElement;
  const confirm = h('input', {
    class: 'input',
    type: 'password',
    autocomplete: 'new-password',
    placeholder: '再次输入密码',
  }) as HTMLInputElement;
  const denyPublic = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  const error = errorBox();
  const submit = btn('设置并进入', { variant: 'primary', type: 'submit' });
  let busy = false;

  const form = h(
    'form',
    {
      class: 'auth-form',
      onSubmit: (e: Event) => {
        e.preventDefault();
        void submitForm();
      },
    },
    !opts.clientLan
      ? h(
          'div',
          { class: 'alert alert-warn' },
          '当前通过公网访问。勾选「禁止公网访问」后，保存时公网请求将被拒绝，请确保之后能从局域网或服务器本机访问；如确实需要公网访问，请取消勾选。',
        )
      : null,
    error,
    field('用户名', username, '必须输入用户名/密码', true),
    field('密码', password, '必须输入密码', true),
    field('确认密码', confirm, '再次输入密码', true),
    h(
      'div',
      { class: 'field auth-check' },
      h('label', { class: 'checkbox' }, denyPublic, '禁止公网访问'),
      h('div', { class: 'hint' }, '启用后禁止从公网访问此页面'),
    ),
    h('div', { class: 'card-actions auth-actions' }, submit),
  );

  async function submitForm(): Promise<void> {
    if (busy) return;
    const name = username.value.trim();
    const pass = password.value;
    if (!name || !pass) {
      showError(error, '必须输入用户名/密码');
      return;
    }
    if (pass !== confirm.value) {
      showError(error, '两次输入的密码不一致');
      confirm.select();
      return;
    }
    busy = true;
    submit.disabled = true;
    clearError(error);
    try {
      const state = await setupAuth({ username: name, password: pass, deny_public: denyPublic.checked });
      opts.onDone(state);
    } catch (e) {
      showError(error, errorMessage(e));
    } finally {
      busy = false;
      submit.disabled = false;
    }
  }

  root.replaceChildren(authShell('初始化管理员账号', '首次使用需要先设置登录用户名和密码', form));
  username.focus();
}

/** 「禁止公网访问」生效时的提示页。 */
export function renderBlocked(root: HTMLElement, message: string): void {
  root.replaceChildren(
    h(
      'div',
      { class: 'auth-wrap' },
      h(
        'div',
        { class: 'card auth-card' },
        h('div', { class: 'auth-head' }, h('h1', null, '禁止公网访问'), h('p', { class: 'muted' }, message)),
        h(
          'p',
          { class: 'modal-text' },
          '请从局域网或服务器本机访问管理页面；也可以在局域网登录后，在「设置」中关闭「禁止公网访问」。',
        ),
        h('div', { class: 'card-actions auth-actions' }, btn('重新加载', { onClick: () => location.reload() })),
      ),
    ),
  );
}

/** 启动时无法连接/响应异常。 */
export function renderBootError(root: HTMLElement, message: string): void {
  root.replaceChildren(
    h(
      'div',
      { class: 'auth-wrap' },
      h(
        'div',
        { class: 'card auth-card' },
        h('div', { class: 'auth-head' }, h('h1', null, '无法打开管理界面'), h('p', { class: 'muted' }, message)),
        h('div', { class: 'card-actions auth-actions' }, btn('重新加载', { onClick: () => location.reload() })),
      ),
    ),
  );
}
