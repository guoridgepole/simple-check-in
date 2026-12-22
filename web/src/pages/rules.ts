/** 规则：默认规则表单 + 未来 5 次执行时间预览（GET /api/rules/preview）。 */
import { getRules, previewRules, putRules, type Rule } from '../api';
import { createRuleForm } from '../components/rule-form';
import { h } from '../dom';
import { fmtDateTime, fmtWeekday } from '../format';
import { btn, errorMessage, toast } from '../ui';
import type { Page } from '../router';

export const rulesPage: Page = {
  mount(root) {
    const ruleForm = createRuleForm();
    const previewList = h('ol', { class: 'preview-list' });
    const savedInfo = h('p', { class: 'muted', 'aria-live': 'polite' }, '正在加载…');
    const saveBtn = btn('保存规则', { variant: 'primary', onClick: () => void save() });
    const resetBtn = btn('放弃修改', { variant: 'ghost', onClick: () => void load() });
    const refreshPreviewBtn = btn('刷新预览', { variant: 'ghost', onClick: () => void loadPreview() });

    let savedRule: Rule | null = null;
    let dirty = false;
    let disposed = false;
    let saving = false;

    root.append(
      h(
        'div',
        { class: 'page-head' },
        h('div', null, h('h1', null, '规则'), h('p', { class: 'muted' }, '默认签到时间规则；账号可以在「账号」页单独覆盖')),
      ),
      h(
        'div',
        { class: 'grid-2' },
        h('div', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, '默认规则'), savedInfo), ruleForm.el),
        h(
          'div',
          { class: 'card' },
          h(
            'div',
            { class: 'card-head' },
            h('h2', { class: 'card-title' }, '未来 5 次执行时间'),
            refreshPreviewBtn,
          ),
          h('p', { class: 'muted', style: { fontSize: '12px', marginTop: 0 } }, '按已保存的规则计算（抖动前），按浏览器本地时区显示'),
          previewList,
        ),
        h('div', { class: 'card-actions', style: { gridColumn: '1 / -1', marginTop: 0 } }, saveBtn, resetBtn),
      ),
    );

    ruleForm.onChange(() => {
      dirty = true;
      updateSavedInfo();
    });

    function updateSavedInfo() {
      savedInfo.textContent = savedRule
        ? dirty
          ? '有未保存的修改'
          : '已保存'
        : '正在加载…';
    }

    async function load() {
      try {
        const { default: rule } = await getRules();
        savedRule = rule;
        ruleForm.load(rule);
        dirty = false;
        updateSavedInfo();
      } catch (e) {
        savedInfo.textContent = '加载失败';
        toast(`加载规则失败：${errorMessage(e)}`, 'error');
      }
    }

    async function loadPreview() {
      try {
        const { runs } = await previewRules(5);
        if (disposed) return;
        previewList.replaceChildren(
          ...runs.map(
            (t) =>
              h(
                'li',
                null,
                h('span', { class: 'mono' }, fmtDateTime(t)),
                h('span', { class: 'muted preview-weekday' }, fmtWeekday(t)),
              ),
          ),
          ...(runs.length === 0 ? [h('li', { class: 'muted' }, '按当前规则没有未来的执行时间')] : []),
        );
      } catch (e) {
        previewList.replaceChildren(h('li', { class: 'muted' }, `无法获取预览：${errorMessage(e)}`));
      }
    }

    async function save() {
      if (saving) return;
      let rule: Rule;
      try {
        rule = ruleForm.read();
      } catch (e) {
        toast(errorMessage(e), 'error');
        return;
      }
      saving = true;
      saveBtn.disabled = true;
      try {
        const { default: saved } = await putRules(rule);
        savedRule = saved;
        ruleForm.load(saved);
        dirty = false;
        updateSavedInfo();
        toast('规则已保存', 'success');
        await loadPreview();
      } catch (e) {
        toast(`保存失败：${errorMessage(e)}`, 'error');
      } finally {
        saving = false;
        saveBtn.disabled = false;
      }
    }

    void load().then(() => loadPreview());
    return () => {
      disposed = true;
    };
  },
};
