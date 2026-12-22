/** 设置：可写字段表单（PUT /api/settings）、只读字段、配置导出/导入。 */
import { exportConfig, getSettings, importConfig, putSettings, type Settings } from '../api';
import { h } from '../dom';
import { fmtDateTime } from '../format';
import { btn, confirmDialog, errorMessage, field, pageHead, toast } from '../ui';
import type { Page } from '../router';

export const settingsPage: Page = {
  mount(root) {
    let settings: Settings | null = null;
    let disposed = false;
    let saving = false;

    const appVersion = h('input', { class: 'input mono', type: 'text', placeholder: '例如 11.1.98', autocomplete: 'off' });
    const appVersionRev = h('input', { class: 'input mono', type: 'text', placeholder: '例如 1198', autocomplete: 'off' });
    const egressBase = h('input', { class: 'input mono', type: 'text', placeholder: 'http://127.0.0.1:8080/egress', autocomplete: 'off' });
    const logKeep = h('input', { class: 'input', type: 'number', min: 1, step: 1 });
    const serverTime = h('dd', { class: 'mono' }, '—');
    const configVersion = h('dd', { class: 'mono' }, '—');
    const saveBtn = btn('保存设置', { variant: 'primary', onClick: () => void save() });
    const resetBtn = btn('放弃修改', { variant: 'ghost', onClick: () => fill() });

    const redactInput = h('input', { type: 'checkbox', checked: true });
    const exportBtn = btn('导出配置', { onClick: () => void doExport() });
    const fileInput = h('input', { type: 'file', accept: 'application/json,.json', class: 'hidden', onChange: () => void doImport() });
    const importBtn = btn('导入配置', { onClick: () => fileInput.click() });
    const importHint = h('p', { class: 'muted', style: { fontSize: '12px', margin: '6px 0 0' } }, '导入会覆盖当前全部账号、规则与设置，请先导出备份。');
    const egressField = field('egress_base', egressBase, '出网代理（nginx /egress）的地址');
    egressField.classList.add('span-2');

    root.append(
      pageHead('设置', 'App 版本、出网代理地址与日志保留数量'),
      h(
        'div',
        { class: 'grid-2' },
        h(
          'form',
          {
            class: 'card',
            onSubmit: (e: Event) => {
              e.preventDefault();
              void save();
            },
          },
          h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, '可写设置')),
          h(
            'div',
            { class: 'form-grid' },
            field('app_version', appVersion, '请求头中声明的 App 版本'),
            field('app_version_rev', appVersionRev, '请求头中声明的 App 版本修订号'),
            egressField,
            field('log_keep', logKeep, '运行记录保留条数'),
          ),
          h('div', { class: 'card-actions' }, saveBtn, resetBtn),
        ),
        h(
          'div',
          { class: 'card' },
          h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, '只读信息')),
          h(
            'dl',
            { class: 'readonly-list' },
            h('div', null, h('dt', null, 'listen'), h('dd', { class: 'listen' }, '—')),
            h('div', null, h('dt', null, 'server_time'), serverTime),
            h('div', null, h('dt', null, 'config_version'), configVersion),
            h('div', null, h('dt', null, 'version'), h('dd', { class: 'version' }, '—')),
          ),
        ),
        h(
          'div',
          { class: 'card' },
          h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, '配置备份')),
          h(
            'div',
            { class: 'checkbox-row', style: { marginBottom: '10px' } },
            h('label', { class: 'checkbox' }, redactInput, '导出时脱敏 Cookie / sk（仅保留末 4 位）'),
          ),
          h('div', { class: 'card-actions', style: { marginTop: 0 } }, exportBtn, importBtn, fileInput),
          importHint,
        ),
      ),
    );

    const listenDd = root.querySelector('.listen') as HTMLElement;
    const versionDd = root.querySelector('.version') as HTMLElement;

    async function load() {
      try {
        settings = await getSettings();
        if (disposed) return;
        fill();
      } catch (e) {
        toast(`加载设置失败：${errorMessage(e)}`, 'error');
      }
    }

    function fill() {
      if (!settings) return;
      appVersion.value = settings.app_version;
      appVersionRev.value = settings.app_version_rev;
      egressBase.value = settings.egress_base;
      logKeep.value = String(settings.log_keep);
      listenDd.textContent = settings.listen;
      serverTime.textContent = fmtDateTime(settings.server_time);
      configVersion.textContent = String(settings.config_version);
      versionDd.textContent = settings.version;
    }

    async function save() {
      if (saving || !settings) return;
      const keep = Number(logKeep.value);
      if (!appVersion.value.trim() || !appVersionRev.value.trim() || !egressBase.value.trim()) {
        toast('app_version、app_version_rev、egress_base 均不能为空', 'error');
        return;
      }
      if (!Number.isInteger(keep) || keep < 1) {
        toast('log_keep 必须是不小于 1 的整数', 'error');
        return;
      }
      saving = true;
      saveBtn.disabled = true;
      try {
        settings = await putSettings({
          app_version: appVersion.value.trim(),
          app_version_rev: appVersionRev.value.trim(),
          egress_base: egressBase.value.trim(),
          log_keep: keep,
        });
        fill();
        toast('设置已保存', 'success');
      } catch (e) {
        toast(`保存失败：${errorMessage(e)}`, 'error');
      } finally {
        saving = false;
        saveBtn.disabled = false;
      }
    }

    async function doExport() {
      const redact = redactInput.checked;
      if (!redact) {
        const yes = await confirmDialog({
          title: '导出包含明文凭据的配置？',
          message: '未勾选脱敏时，导出文件包含完整 Cookie 与 sk，任何拿到文件的人都能登录你的账号。确定继续？',
          confirmText: '导出明文',
          danger: true,
        });
        if (!yes) return;
      }
      exportBtn.disabled = true;
      try {
        const blob = await exportConfig(redact);
        const d = new Date();
        const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(
          d.getHours(),
        ).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
        const url = URL.createObjectURL(blob);
        const a = h('a', { href: url, download: `simple-check-in-config-${stamp}${redact ? '-redacted' : ''}.json` });
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast('配置已导出', 'success');
      } catch (e) {
        toast(`导出失败：${errorMessage(e)}`, 'error');
      } finally {
        exportBtn.disabled = false;
      }
    }

    async function doImport() {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(await file.text());
      } catch {
        toast(`「${file.name}」不是合法的 JSON 文件`, 'error');
        return;
      }
      const count = Array.isArray((parsed as { accounts?: unknown })?.accounts) ? (parsed as { accounts: unknown[] }).accounts.length : null;
      const yes = await confirmDialog({
        title: `导入「${file.name}」？`,
        message:
          count !== null
            ? `文件包含 ${count} 个账号。导入会覆盖当前全部账号、规则与设置，运行记录将被清空。确定继续？`
            : '无法识别文件中的账号数量。导入会覆盖当前全部配置，确定继续？',
        confirmText: '导入并覆盖',
        danger: true,
      });
      if (!yes) return;
      importBtn.disabled = true;
      try {
        await importConfig(parsed);
        toast('配置已导入', 'success');
        await load();
      } catch (e) {
        toast(`导入失败：${errorMessage(e)}`, 'error');
      } finally {
        importBtn.disabled = false;
      }
    }

    void load();
    return () => {
      disposed = true;
    };
  },
};
