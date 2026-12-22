/** 时间/数字格式化与文案映射（全部按浏览器本地时区显示）。 */
import type { RunTrigger } from './api';

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Unix 秒 → "YYYY-MM-DD HH:mm:ss"（本地时区）；空值显示 "—"。 */
export function fmtDateTime(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—';
  const d = new Date(sec * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(
    d.getMinutes(),
  )}:${pad2(d.getSeconds())}`;
}

export function fmtWeekday(sec: number): string {
  return WEEKDAYS[new Date(sec * 1000).getDay()] ?? '';
}

/** 秒数 → "38 秒" / "2 分 05 秒" / "1 小时 3 分"。 */
export function humanDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—';
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return r ? `${m} 分 ${pad2(r)} 秒` : `${m} 分钟`;
  const hh = Math.floor(m / 60);
  return `${hh} 小时 ${m % 60} 分`;
}

/** 一次运行的耗时：已结束用 finished-started，运行中用"至今"。 */
export function runDuration(startedAt: number | null, finishedAt: number | null, nowSec = Date.now() / 1000): string {
  if (startedAt === null || startedAt === undefined) return '—';
  return humanDuration((finishedAt ?? nowSec) - startedAt);
}

/** 分钟偏移 → "UTC+08:00"。 */
export function fmtOffset(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+';
  const a = Math.abs(minutes);
  return `UTC${sign}${pad2(Math.floor(a / 60))}:${pad2(a % 60)}`;
}

export const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export const STATE_LABEL: Record<string, string> = {
  none: '未执行',
  running: '运行中',
  success: '成功',
  partial: '部分成功',
  failed: '失败',
  needs_relogin: '需重新登录',
};

export const KIND_FALLBACK: Record<string, string> = { smzdm: '什么值得买' };

export const TRIGGER_LABEL: Record<RunTrigger, string> = {
  schedule: '定时',
  manual: '手动',
  catch_up: '补跑',
  retry: '网络重试',
};

export const STEP_LABEL: Record<string, string> = {
  show_view: '查看签到卡片',
  checkin: '签到',
  all_reward: '领取全部奖励',
  extra_reward: '额外奖励',
  vip: '会员信息',
};

export const STEP_STATE_LABEL: Record<string, string> = {
  success: '成功',
  failed: '失败',
  skipped: '跳过',
};
