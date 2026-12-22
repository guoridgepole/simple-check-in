/**
 * 规则编辑器（Rules 页与账号抽屉共用）。
 * load(rule) 回填；read() 校验并返回 Rule，校验失败抛 Error（message 为可直接展示的中文）。
 */
import type { Rule, RuleMode } from '../api';
import { h } from '../dom';
import { fmtOffset, WEEKDAYS } from '../format';
import { field } from '../ui';

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
/** 常见的半小时时区（印度、尼泊尔、伊朗、澳大利亚中部等）。 */
const EXTRA_TZ = [210, 330, 345, 570, 630];

function tzOptions(): number[] {
  const set = new Set<number>();
  for (let m = -720; m <= 840; m += 60) set.add(m);
  for (const m of EXTRA_TZ) set.add(m);
  return [...set].sort((a, b) => a - b);
}

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const; // 周一 … 周日

let uid = 0;

export interface RuleForm {
  readonly el: HTMLElement;
  load(rule: Rule): void;
  read(): Rule;
  onChange(cb: () => void): void;
}

function parseInt(input: HTMLInputElement, label: string, min: number, max: number): number {
  const raw = input.value.trim();
  const n = Number(raw);
  if (raw === '' || !Number.isInteger(n)) throw new Error(`${label}必须是整数`);
  if (n < min || n > max) throw new Error(`${label}取值范围为 ${min}..${max}`);
  return n;
}

export function createRuleForm(opts: { compact?: boolean } = {}): RuleForm {
  const group = `rule-mode-${++uid}`;

  const modeDaily = h('input', { type: 'radio', name: group, value: 'daily' });
  const modeWeekly = h('input', { type: 'radio', name: group, value: 'weekly' });
  const modeValue = (): RuleMode => (modeWeekly.checked ? 'weekly' : 'daily');

  const timeInput = h('input', { class: 'input mono', type: 'time', step: 60, required: true });
  const weekdayBoxes = WEEKDAY_ORDER.map((d) =>
    h('label', { class: 'checkbox', title: d === 0 ? '周日' : undefined }, h('input', { type: 'checkbox', value: String(d) }), WEEKDAYS[d]),
  );
  const tzSelect = h(
    'select',
    { class: 'select' },
    tzOptions().map((m) => h('option', { value: String(m) }, fmtOffset(m))),
  );
  const jitterInput = h('input', { class: 'input', type: 'number', min: 0, max: 180, step: 1 });
  const attemptsInput = h('input', { class: 'input', type: 'number', min: 1, max: 6, step: 1 });
  const backoffInput = h('input', { class: 'input mono', type: 'text', placeholder: '5, 15, 30', spellcheck: 'false' });
  const staggerMin = h('input', { class: 'input', type: 'number', min: 0, max: 3600, step: 1, 'aria-label': '最小间隔秒数' });
  const staggerMax = h('input', { class: 'input', type: 'number', min: 0, max: 3600, step: 1, 'aria-label': '最大间隔秒数' });
  const catchUpInput = h('input', { type: 'checkbox' });

  const weekdayField = field(
    '执行星期',
    h('div', { class: 'weekdays' }, ...weekdayBoxes),
    '仅按星期模式生效；0 表示周日',
  );
  weekdayField.classList.add('span-2');

  const backoffField = field(
    '重试退避（分钟）',
    backoffInput,
    '用英文逗号分隔 1–6 个数字，依次为第 1..n 次重试前的等待时间；仅网络错误重试',
  );
  backoffField.classList.add('span-2');

  const staggerField = field(
    '账号间隔（秒）',
    h('div', { class: 'inline-fields' }, staggerMin, h('span', { class: 'muted' }, '至'), staggerMax),
    '多账号串行执行时，相邻账号之间的随机间隔范围',
  );
  staggerField.classList.add('span-2');

  const el = h(
    'div',
    { class: `rule-form${opts.compact ? ' compact' : ''}` },
    field('模式', h('div', { class: 'radio-row' }, h('label', { class: 'radio' }, modeDaily, '每天'), h('label', { class: 'radio' }, modeWeekly, '按星期'))),
    field('执行时间', timeInput, '规则时区的本地时间，格式 HH:MM', true),
    field('时区', tzSelect, '决定"本地时间"所在的时区'),
    weekdayField,
    field('随机抖动（分钟）', jitterInput, '到点后随机延迟 0..N 分钟再执行'),
    field('最大尝试次数', attemptsInput, '包含首次；仅网络错误重试'),
    backoffField,
    staggerField,
    field(
      '补跑',
      h('label', { class: 'switch' }, catchUpInput, h('span', { class: 'track', 'aria-hidden': 'true' }), h('span', null, '服务重启后若错过当日时间则补跑')),
    ),
  );

  const syncMode = () => weekdayField.classList.toggle('hidden', modeValue() !== 'weekly');
  el.addEventListener('change', syncMode);
  el.addEventListener('input', syncMode);

  return {
    el,
    onChange(cb) {
      el.addEventListener('input', cb);
      el.addEventListener('change', cb);
    },
    load(rule) {
      (rule.mode === 'weekly' ? modeWeekly : modeDaily).checked = true;
      timeInput.value = rule.time;
      const selected = new Set(rule.weekdays ?? [1, 2, 3, 4, 5, 6]);
      for (const box of weekdayBoxes) {
        const input = box.querySelector('input');
        if (input) input.checked = selected.has(Number(input.value));
      }
      tzSelect.value = String(rule.tz_offset_minutes);
      if (tzSelect.value === '') tzSelect.value = '480'; // 后端给出的偏移不在选项中时退回默认
      jitterInput.value = String(rule.jitter_minutes);
      attemptsInput.value = String(rule.retry.max_attempts);
      backoffInput.value = rule.retry.backoff_minutes.join(', ');
      staggerMin.value = String(rule.stagger_seconds[0] ?? 0);
      staggerMax.value = String(rule.stagger_seconds[1] ?? 0);
      catchUpInput.checked = rule.catch_up;
      syncMode();
    },
    read() {
      const mode = modeValue();
      if (!TIME_RE.test(timeInput.value.trim())) throw new Error('执行时间格式应为 HH:MM');

      const weekdays: number[] = [];
      for (const box of weekdayBoxes) {
        const input = box.querySelector('input');
        if (input?.checked) weekdays.push(Number(input.value));
      }
      if (mode === 'weekly' && weekdays.length === 0) throw new Error('按星期模式至少需要选择一个星期');

      const tz = Number(tzSelect.value);
      if (!Number.isInteger(tz) || tz < -720 || tz > 840) throw new Error('时区取值范围为 -720..840 分钟');

      const maxAttempts = parseInt(attemptsInput, '最大尝试次数', 1, 6);
      const backoff = backoffInput.value
        .split(/[,，\s]+/)
        .filter((s) => s !== '')
        .map(Number);
      if (backoff.length < 1 || backoff.length > 6) throw new Error('重试退避需要 1..6 个数字');
      if (!backoff.every((v) => Number.isInteger(v) && v >= 1 && v <= 1440)) throw new Error('重试退避的每个数字应在 1..1440 之间');

      const a = parseInt(staggerMin, '账号间隔最小值', 0, 3600);
      const b = parseInt(staggerMax, '账号间隔最大值', 0, 3600);
      if (a > b) throw new Error('账号间隔需满足 最小值 ≤ 最大值');

      return {
        mode,
        time: timeInput.value.trim(),
        ...(mode === 'weekly' ? { weekdays: [...weekdays].sort((x, y) => x - y) } : {}),
        tz_offset_minutes: tz,
        jitter_minutes: parseInt(jitterInput, '随机抖动', 0, 180),
        retry: { max_attempts: maxAttempts, backoff_minutes: backoff },
        stagger_seconds: [a, b],
        catch_up: catchUpInput.checked,
      };
    },
  };
}
