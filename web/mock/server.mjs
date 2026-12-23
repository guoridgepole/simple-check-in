#!/usr/bin/env node
/**
 * simple-check-in 开发用 mock 服务器（纯 Node ≥ 18，无第三方依赖）。
 *
 * - 按 docs/api.md 实现 /api 全部接口：统一信封 {ok:true,data} / {ok:false,error}，
 *   200/400/404/409/500 状态码，bad_request/not_found/conflict/internal 错误码，
 *   凭据只在写入时出现，任何读取接口只返回脱敏值（**** + 末 4 位，未设置为空串）；
 * - 数据全部在内存中（重启即重置），时间相对启动时刻生成，演示数据始终"新鲜"：
 *   2 个账号、十余条运行记录，覆盖 success / partial / failed / needs_relogin / running；
 * - 静态托管 ../dist（`pnpm build` 的产物），即管理界面 SPA；
 * - "立即签到"会模拟真实执行：运行记录先为 running，数秒后结束并更新账号今日状态；
 *   "测试连接"对 Cookie 已失效的账号返回 logged_in=false 并置 needs_relogin；
 * - 推送（/api/push）：渠道增删改查与字段声明，"测试"只模拟一次钉钉往返，不真正发送；
 *   导出/导入包含 push.channels，脱敏导出隐藏全部渠道配置值。
 *
 * 启动：pnpm mock  或  node mock/server.mjs
 * 环境变量：PORT（默认 8090）、HOST（默认 127.0.0.1，与契约一致）
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIST = path.resolve(__dirname, '..', 'dist');
const DAY = 86400;
const MAX_BODY = 1024 * 1024; // 契约：请求体 ≤ 1 MiB
const SESSION_COOKIE = 'sci_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PBKDF2_ITERATIONS = 100000;
const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_LOCK_MS = 5 * 60 * 1000;
const LOGIN_FAILURE_MEMORY_MS = 15 * 60 * 1000;

// ---------------------------------------------------------------------------
// 口令哈希、会话 Cookie、来源判断（与 Rattle 后端保持同一语义）
// ---------------------------------------------------------------------------

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const digest = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 32, 'sha256');
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${salt.toString('hex')}$${digest.toString('hex')}`;
}

function constantTimeEqual(a, b) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 1000000) return false;
  const salt = Buffer.from(parts[2], 'hex');
  if (salt.length < 8) return false;
  const digest = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  return constantTimeEqual(digest.toString('hex'), parts[3]);
}

function normalizeIp(raw) {
  let text = String(raw ?? '').trim().toLowerCase();
  if (text.startsWith('[') && text.includes(']')) text = text.slice(1, text.indexOf(']'));
  if (text.startsWith('::ffff:')) text = text.slice(7);
  if (!text) return null;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (v4) {
    const parts = v4.slice(1).map(Number);
    if (parts.some((n) => n > 255)) return null;
    return parts.join('.');
  }
  if (!text.includes(':')) return null;
  return text;
}

function isLanIp(raw) {
  const ip = normalizeIp(raw);
  if (!ip) return false;
  if (ip.includes(':')) {
    if (ip === '::1') return true;
    const first = parseInt(ip.split(':')[0] || '0', 16);
    if (!Number.isFinite(first)) return false;
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
  }
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

function isLanClient(req) {
  const peer = normalizeIp(req.socket.remoteAddress || '');
  if (!peer || !isLanIp(peer)) return false;
  const xri = req.headers['x-real-ip'];
  if (xri !== undefined) {
    const ip = normalizeIp(Array.isArray(xri) ? xri[0] : xri);
    return ip !== null && isLanIp(ip);
  }
  return true;
}

function clientKey(req) {
  const peer = normalizeIp(req.socket.remoteAddress || '');
  if (!peer) return 'unknown';
  if (peer === '127.0.0.1' || peer === '::1') {
    const xri = normalizeIp(Array.isArray(req.headers['x-real-ip']) ? req.headers['x-real-ip'][0] : req.headers['x-real-ip']);
    if (xri) return xri;
  }
  return peer;
}

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    if (!name) continue;
    out[name] = part.slice(i + 1).trim();
  }
  return out;
}

function sessionToken(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  return typeof token === 'string' && token ? token : null;
}

function isSessionValid(state, req) {
  const token = sessionToken(req);
  if (!token) return false;
  const expires = state.sessions.get(token);
  if (expires === undefined) return false;
  if (expires <= Date.now()) {
    state.sessions.delete(token);
    return false;
  }
  return true;
}

function sessionCookie(token) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

function pruneSessions(state) {
  const now = Date.now();
  for (const [token, expires] of state.sessions) {
    if (expires <= now) state.sessions.delete(token);
  }
}

// ---------------------------------------------------------------------------
// 时间：公历日期 ↔ 本地日（按规则时区偏移），不依赖服务器本地时区
// ---------------------------------------------------------------------------

const now = () => Math.floor(Date.now() / 1000);
const pad2 = (n) => String(n).padStart(2, '0');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 某一秒在规则时区下的"本地日序号"（自 1970-01-01 起）。 */
const dayIndexOf = (sec, tz) => Math.floor((sec + tz * 60) / DAY);
const dateOfDay = (dayIndex) => {
  const d = new Date(dayIndex * DAY * 1000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
};
const weekdayOfDay = (dayIndex) => new Date(dayIndex * DAY * 1000).getUTCDay();
const todayStr = (tz, t = now()) => dateOfDay(dayIndexOf(t, tz));

/** 本地日 dayIndex 的 hh:mm 对应的 Unix 秒。 */
function epochOfDay(dayIndex, hhmm, tz) {
  const [hh, mm] = hhmm.split(':').map(Number);
  return dayIndex * DAY + hh * 3600 + mm * 60 - tz * 60;
}

/** 契约 next_run：返回严格大于 nowSec 的下一次发生时刻（抖动前）；无则 null。 */
function nextRun(rule, nowSec) {
  const tz = rule.tz_offset_minutes;
  const startDay = dayIndexOf(nowSec, tz);
  for (let i = 0; i < 800; i++) {
    const day = startDay + i;
    const t = epochOfDay(day, rule.time, tz);
    if (t <= nowSec) continue;
    if (rule.mode === 'weekly' && !rule.weekdays.includes(weekdayOfDay(day))) continue;
    return t;
  }
  return null;
}

function previewRuns(rule, count, nowSec) {
  const runs = [];
  let t = nowSec;
  while (runs.length < count) {
    const n = nextRun(rule, t);
    if (n == null) break;
    runs.push(n);
    t = n;
  }
  return runs;
}

// ---------------------------------------------------------------------------
// 错误类型（映射到契约的状态码与 error.code）
// ---------------------------------------------------------------------------

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
class BadRequest extends HttpError {
  constructor(message) {
    super(400, 'bad_request', message);
  }
}
class NotFound extends HttpError {
  constructor(message) {
    super(404, 'not_found', message);
  }
}
class Conflict extends HttpError {
  constructor(message) {
    super(409, 'conflict', message);
  }
}

// ---------------------------------------------------------------------------
// 校验（失败统一抛 400 bad_request，message 为可直接展示的中文）
// ---------------------------------------------------------------------------

const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
const isStr = (v) => typeof v === 'string';

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function validateRule(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequest('规则必须是 JSON 对象');
  const { mode } = input;
  if (mode !== 'daily' && mode !== 'weekly') throw new BadRequest('mode 必须是 daily 或 weekly');
  if (!isStr(input.time) || !TIME_RE.test(input.time)) throw new BadRequest('time 必须是 HH:MM 格式');

  let weekdays = [1, 2, 3, 4, 5, 6];
  if (input.weekdays !== undefined && input.weekdays !== null) {
    if (!Array.isArray(input.weekdays) || !input.weekdays.every((v) => isInt(v) && v >= 0 && v <= 6)) {
      throw new BadRequest('weekdays 必须是 0–6 的整数数组');
    }
    weekdays = [...new Set(input.weekdays)];
  }
  if (mode === 'weekly' && weekdays.length === 0) throw new BadRequest('weekly 模式至少需要选择一个星期');

  const tz = input.tz_offset_minutes === undefined ? 480 : input.tz_offset_minutes;
  if (!isInt(tz) || tz < -720 || tz > 840) throw new BadRequest('tz_offset_minutes 取值范围为 -720..840');

  const jitter = input.jitter_minutes === undefined ? 0 : input.jitter_minutes;
  if (!isInt(jitter) || jitter < 0 || jitter > 180) throw new BadRequest('jitter_minutes 取值范围为 0..180');

  const retry = input.retry === undefined ? { max_attempts: 3, backoff_minutes: [5, 15, 30] } : input.retry;
  if (!retry || typeof retry !== 'object' || Array.isArray(retry)) throw new BadRequest('retry 必须是对象');
  if (!isInt(retry.max_attempts) || retry.max_attempts < 1 || retry.max_attempts > 6) {
    throw new BadRequest('retry.max_attempts 取值范围为 1..6');
  }
  if (
    !Array.isArray(retry.backoff_minutes) ||
    retry.backoff_minutes.length < 1 ||
    retry.backoff_minutes.length > 6 ||
    !retry.backoff_minutes.every((v) => isInt(v) && v >= 1 && v <= 1440)
  ) {
    throw new BadRequest('retry.backoff_minutes 需要 1..6 个 1..1440 的整数');
  }

  const stagger = input.stagger_seconds === undefined ? [10, 30] : input.stagger_seconds;
  if (!Array.isArray(stagger) || stagger.length !== 2 || !stagger.every(isInt)) {
    throw new BadRequest('stagger_seconds 必须是 [最小, 最大] 两个整数');
  }
  const [a, b] = stagger;
  if (a < 0 || a > b || b > 3600) throw new BadRequest('stagger_seconds 需满足 0 ≤ 最小 ≤ 最大 ≤ 3600');

  const catchUp = input.catch_up === undefined ? true : input.catch_up;
  if (typeof catchUp !== 'boolean') throw new BadRequest('catch_up 必须为布尔值');

  return {
    mode,
    time: input.time,
    weekdays,
    tz_offset_minutes: tz,
    jitter_minutes: jitter,
    retry: { max_attempts: retry.max_attempts, backoff_minutes: [...retry.backoff_minutes] },
    stagger_seconds: [a, b],
    catch_up: catchUp,
  };
}

function parseAccountInput(body, { create }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequest('请求体必须是 JSON 对象');
  const name = isStr(body.name) ? body.name.trim() : '';
  if (!name) throw new BadRequest('请填写账号名称');
  if (name.length > 64) throw new BadRequest('账号名称最多 64 个字符');
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw new BadRequest('enabled 必须为布尔值');
  const enabled = body.enabled === undefined ? true : body.enabled;

  const cookie = isStr(body.cookie) ? body.cookie.trim() : '';
  if (create && !cookie) throw new BadRequest('请填写 Cookie');
  if (cookie.length > 65536) throw new BadRequest('Cookie 过长');

  const kind = isStr(body.kind) ? body.kind.trim() : undefined;
  const sk = isStr(body.sk) ? body.sk.trim() : '';
  if (sk.length > 4096) throw new BadRequest('sk 过长');
  if (body.clear_sk !== undefined && typeof body.clear_sk !== 'boolean') throw new BadRequest('clear_sk 必须为布尔值');
  const clearSk = body.clear_sk === true;

  let rule = null;
  if (body.rule !== undefined && body.rule !== null) rule = validateRule(body.rule);

  return {
    kind, name, enabled, cookie, sk, clear_sk: clearSk, rule };
}

function parseSettingsInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequest('请求体必须是 JSON 对象');
  const out = {};
  for (const key of ['app_version', 'app_version_rev', 'egress_base']) {
    const v = body[key];
    if (!isStr(v) || !v.trim()) throw new BadRequest(`${key} 必须是非空字符串`);
    out[key] = v.trim();
  }
  if (!isInt(body.log_keep) || body.log_keep < 1) throw new BadRequest('log_keep 必须是不小于 1 的整数');
  out.log_keep = body.log_keep;
  if (body.username !== undefined) {
    if (!isStr(body.username)) throw new BadRequest('用户名必须为字符串');
    const username = body.username.trim();
    if (!username) throw new BadRequest('用户名不能为空');
    if ([...username].length > 64) throw new BadRequest('用户名最多 64 个字符');
    if (/[\u0000-\u001f\u007f]/.test(username)) throw new BadRequest('用户名不能包含控制字符');
    out.username = username;
  }
  if (body.password !== undefined) {
    if (!isStr(body.password)) throw new BadRequest('密码必须为字符串');
    if (body.password) {
      if (Buffer.byteLength(body.password, 'utf8') > 256) throw new BadRequest('密码最多 256 字节');
      if (!body.password.trim()) throw new BadRequest('密码不能全为空白');
      out.password = body.password;
    }
  }
  if (body.deny_public !== undefined) {
    if (typeof body.deny_public !== 'boolean') throw new BadRequest('deny_public 必须为布尔值');
    out.deny_public = body.deny_public;
  }
  return out;
}

function parseAuthCredentials(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequest('请求体必须是 JSON 对象');
  const username = isStr(body.username) ? body.username.trim() : '';
  const password = isStr(body.password) ? body.password : '';
  if (!username) throw new BadRequest('用户名不能为空');
  if ([...username].length > 64) throw new BadRequest('用户名最多 64 个字符');
  if (/[\u0000-\u001f\u007f]/.test(username)) throw new BadRequest('用户名不能包含控制字符');
  if (!password) throw new BadRequest('密码不能为空');
  if (Buffer.byteLength(password, 'utf8') > 256) throw new BadRequest('密码最多 256 字节');
  if (!password.trim()) throw new BadRequest('密码不能全为空白');
  return { username, password };
}

// ---------------------------------------------------------------------------
// 推送渠道（与后端 src/push.rt 同一语义）：字段由 kinds 声明，前端动态渲染
// ---------------------------------------------------------------------------

const PUSH_EVENTS = ['success', 'partial', 'failed', 'needs_relogin'];

const PUSH_KINDS = [
  {
    kind: 'dingtalk',
    label: '钉钉机器人',
    fields: [
      {
        key: 'webhook',
        label: 'Webhook 地址',
        required: true,
        secret: true,
        placeholder: 'https://oapi.dingtalk.com/robot/send?access_token=...',
        hint: '钉钉群 → 群设置 → 机器人 → 自定义机器人，复制 Webhook 地址',
      },
      {
        key: 'secret',
        label: '加签密钥',
        required: false,
        secret: true,
        placeholder: 'SEC...',
        hint: '机器人安全设置中的「加签」密钥；使用关键词或 IP 白名单时可留空',
      },
    ],
  },
];
const DINGTALK_WEBHOOK_PREFIX = 'https://oapi.dingtalk.com/robot/send?';
const isMaskedValue = (v) => typeof v === 'string' && v.startsWith('****');

function validatePushEvents(events) {
  if (!Array.isArray(events) || events.length === 0) throw new BadRequest('至少选择一个推送事件');
  const seen = new Set();
  for (const e of events) {
    if (!isStr(e)) throw new BadRequest('推送事件必须为字符串数组');
    if (!PUSH_EVENTS.includes(e)) throw new BadRequest(`未知的推送事件：${e}`);
    if (seen.has(e)) throw new BadRequest(`推送事件重复：${e}`);
    seen.add(e);
  }
  return [...events];
}

function validatePushChannelFields(kind, config) {
  const spec = PUSH_KINDS.find((k) => k.kind === kind);
  if (!spec) throw new BadRequest(`暂不支持的推送方式：${kind}`);
  const allowed = new Set(spec.fields.map((f) => f.key));
  for (const key of Object.keys(config)) {
    if (!allowed.has(key)) throw new BadRequest(`未知的配置项：${key}`);
  }
  for (const f of spec.fields) {
    if (f.required && !config[f.key]) throw new BadRequest(`请填写${f.label}`);
  }
  if (kind === 'dingtalk') {
    const webhook = config.webhook ?? '';
    if (webhook && !webhook.startsWith(DINGTALK_WEBHOOK_PREFIX)) {
      throw new BadRequest(`Webhook 必须以 ${DINGTALK_WEBHOOK_PREFIX} 开头`);
    }
    if (webhook && /[\s\u0000-\u001f\u007f]/.test(webhook)) throw new BadRequest('Webhook 地址不能包含空白或控制字符');
    if (webhook && !/[?&]access_token=[^&]+/.test(webhook)) throw new BadRequest('Webhook 缺少 access_token 参数');
    const secret = config.secret ?? '';
    if (secret && /[\s\u0000-\u001f\u007f]/.test(secret)) throw new BadRequest('加签密钥不能包含空白或控制字符');
  }
}

function parsePushInput(body, { create }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequest('请求体必须是 JSON 对象');
  const name = isStr(body.name) ? body.name.trim() : '';
  if (!name) throw new BadRequest('请填写推送渠道名称');
  if ([...name].length > 64) throw new BadRequest('推送渠道名称最多 64 个字符');
  if (body.kind !== undefined && !isStr(body.kind)) throw new BadRequest('kind 必须为字符串');
  const kind = isStr(body.kind) ? body.kind.trim() : '';
  if (create && !PUSH_KINDS.some((k) => k.kind === kind)) {
    throw new BadRequest(kind ? `暂不支持的推送方式：${kind}` : '请选择推送方式');
  }
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw new BadRequest('enabled 必须为布尔值');
  const enabled = body.enabled === undefined ? true : body.enabled;
  const events = validatePushEvents(body.events);
  const config = {};
  if (body.config !== undefined) {
    if (!body.config || typeof body.config !== 'object' || Array.isArray(body.config)) throw new BadRequest('config 必须为对象');
    for (const [key, value] of Object.entries(body.config)) {
      if (!isStr(value)) throw new BadRequest(`推送配置项 ${key} 必须为字符串`);
      if (!value.trim() || isMaskedValue(value)) continue; // 空或脱敏占位：保持不变
      config[key] = value.trim();
    }
  }
  const clearFields = [];
  if (body.clear_fields !== undefined) {
    if (!Array.isArray(body.clear_fields) || !body.clear_fields.every(isStr)) throw new BadRequest('clear_fields 必须为字符串数组');
    clearFields.push(...body.clear_fields);
  }
  return { name, kind, enabled, events, config, clearFields };
}

function publicPushChannel(channel) {
  const spec = PUSH_KINDS.find((k) => k.kind === channel.kind);
  const config = {};
  for (const [key, value] of Object.entries(channel.config)) {
    const field = spec?.fields.find((f) => f.key === key);
    config[key] = field && !field.secret ? value : mask(value);
  }
  return {
    id: channel.id,
    kind: channel.kind,
    kind_label: spec?.label ?? channel.kind,
    name: channel.name,
    enabled: channel.enabled,
    events: channel.events,
    config,
  };
}

function newPushChannelId(state) {
  state.seq += 1;
  return `push_${(state.seq * 2654435761).toString(16).slice(0, 8).padStart(8, '0')}`;
}

// ---------------------------------------------------------------------------
// 内存数据
// ---------------------------------------------------------------------------

const mask = (s) => (s ? `****${s.slice(-4)}` : '');

function emptyToday(date) {
  return {
    date,
    state: 'none',
    started_at: null,
    finished_at: null,
    summary: '',
    daily_num: null,
    cgold: null,
    silver: null,
  };
}

const tzOf = (account, state) => (account.rule ?? state.rules.default).tz_offset_minutes;

function effectiveToday(account, state) {
  const date = todayStr(tzOf(account, state));
  return account.today && account.today.date === date ? account.today : emptyToday(date);
}

function nextRunAt(account, state) {
  if (!account.enabled || account.needs_relogin) return null;
  return nextRun(account.rule ?? state.rules.default, now());
}

const KIND_LABEL = { smzdm: '什么值得买' };

function publicAccount(account, state) {
  return {
    id: account.id,
    name: account.name,
    kind: account.kind ?? 'smzdm',
    kind_label: KIND_LABEL[account.kind ?? 'smzdm'] ?? account.kind,
    enabled: account.enabled,
    cookie_masked: mask(account.cookie),
    has_sk: account.sk !== '',
    sk_masked: mask(account.sk),
    rule: account.rule,
    needs_relogin: account.needs_relogin,
    today: effectiveToday(account, state),
    next_run_at: nextRunAt(account, state),
  };
}

// 各结果的步骤时间线（相对开始的秒偏移、时长、状态、HTTP 状态、error_code、说明）。
const TIMELINE = {
  success: [
    ['show_view', 0, 1, 'success', 200, '0', ''],
    ['checkin', 6, 1, 'success', 200, '0', '签到成功'],
    ['all_reward', 14, 1, 'success', 200, 4, '无可领取奖励'],
    ['extra_reward', 22, 0, 'skipped', null, null, '卡片未展示额外奖励'],
    ['vip', 30, 1, 'success', 200, '0', ''],
  ],
  partial: [
    ['show_view', 0, 1, 'success', 200, '0', ''],
    ['checkin', 6, 1, 'success', 200, '0', '签到成功'],
    ['all_reward', 14, 1, 'failed', 200, '1', '奖励接口返回业务错误'],
    ['extra_reward', 22, 0, 'skipped', null, null, '前置步骤失败'],
    ['vip', 30, 1, 'success', 200, '0', ''],
  ],
  failed: [
    ['show_view', 0, 2, 'failed', 502, null, '出网代理返回 502（已按 5/15/30 分钟重试 3 次）'],
  ],
  needs_relogin: [
    ['show_view', 0, 1, 'failed', 200, '1', '登录态失效（show_view_v2 返回未登录）'],
  ],
};
const TIMELINE_SPAN = 31;

/** 按时间线生成 steps，整体缩放到 [start, end]。 */
function buildSteps(outcome, start, end) {
  const k = Math.max(1, end - start) / TIMELINE_SPAN;
  return TIMELINE[outcome].map(([name, off, dur, st, http, code, msg]) => {
    const s0 = start + Math.round(off * k);
    const s1 = start + Math.round((off + dur) * k);
    return {
      name,
      started_at: s0,
      finished_at: Math.max(s0, s1),
      state: st,
      http_status: http,
      error_code: code,
      message: msg,
    };
  });
}

const SUMMARY = {
  partial: (s) => `签到成功 ${s.daily_num} 天，但领取奖励失败`,
  failed: () => '网络错误：出网代理返回 502（已按 5/15/30 分钟重试 3 次）',
  needs_relogin: () => '登录态失效，请重新登录并更新 Cookie',
};

function newRunId(state) {
  state.seq += 1;
  return `run_${Date.now().toString(36).toUpperCase()}${state.seq.toString(36).toUpperCase().padStart(3, '0')}`;
}
function newAccountId(state) {
  state.seq += 1;
  return `acc_${(state.seq * 2654435761).toString(16).slice(0, 8).padStart(8, '0')}`;
}

/** 结束一次运行：按账号 Cookie 是否有效决定结果，并更新账号今日状态/统计。 */
function finishRun(state, runId) {
  const run = state.runs.find((r) => r.id === runId);
  if (!run || run.state !== 'running') return;
  const account = state.accounts.find((a) => a.id === run.account_id);
  const end = now();
  const outcome = account && account.cookieValid ? 'success' : 'needs_relogin';
  run.steps = buildSteps(outcome, run.started_at, end);
  run.finished_at = end;
  run.state = outcome;

  let stats = account ? { ...account.stats } : { daily_num: 0, cgold: 0, silver: 0 };
  if (outcome === 'success' && account) {
    const tz = tzOf(account, state);
    const yesterday = dateOfDay(dayIndexOf(end, tz) - 1);
    if (account.last_success_date !== run.date) {
      stats.daily_num = account.last_success_date === yesterday ? stats.daily_num + 1 : 1;
      stats.cgold += 12;
      stats.silver += 2;
      account.last_success_date = run.date;
    }
    run.summary = `签到成功 ${stats.daily_num} 天，金币 ${stats.cgold}，碎银 ${stats.silver}`;
  } else {
    run.summary = SUMMARY[outcome](stats);
  }

  if (account) {
    account.running = null;
    account.stats = stats;
    if (outcome === 'needs_relogin') account.needs_relogin = true;
    if (run.date === todayStr(tzOf(account, state))) {
      account.today = {
        date: run.date,
        state: outcome,
        started_at: run.started_at,
        finished_at: end,
        summary: run.summary,
        daily_num: outcome === 'success' ? stats.daily_num : null,
        cgold: outcome === 'success' ? stats.cgold : null,
        silver: outcome === 'success' ? stats.silver : null,
      };
    }
  }
}

/** 开始一次运行（running），durationMs 后结束。 */
function startRun(state, account, trigger, { startedAt = now(), durationMs = 3000 } = {}) {
  if (account.running) throw new Conflict('账号正在运行中，请稍后再试');
  const date = todayStr(tzOf(account, state), startedAt);
  const run = {
    id: newRunId(state),
    account_id: account.id,
    account_name: account.name,
    kind: account.kind ?? 'smzdm',
    kind_label: KIND_LABEL[account.kind ?? 'smzdm'] ?? account.kind,
    trigger,
    date,
    started_at: startedAt,
    finished_at: null,
    state: 'running',
    summary: '正在执行签到流程…',
    steps: [],
  };
  state.runs.unshift(run);
  account.running = run.id;
  account.today = { ...emptyToday(date), state: 'running', started_at: startedAt, summary: '正在执行签到流程…' };
  setTimeout(() => finishRun(state, run.id), durationMs).unref?.();
  return run;
}

async function testAccount(account) {
  await sleep(500); // 模拟一次真实网络往返
  if (account.cookieValid) {
    return {
      ok: true,
      logged_in: true,
      user_id: account.user_id,
      message: '登录态有效',
      card: { checkin_days: Math.max(0, account.stats.daily_num - 1), continue_reward: true },
    };
  }
  account.needs_relogin = true;
  return { ok: true, logged_in: false, user_id: null, message: '登录态已失效，请重新抓取 Cookie', card: null };
}

function createInitialState() {
  const bootAt = now();
  const state = {
    bootAt,
    configVersion: 3,
    seq: 100,
    rules: {
      default: {
        mode: 'daily',
        time: '09:10',
        weekdays: [1, 2, 3, 4, 5, 6],
        tz_offset_minutes: 480,
        jitter_minutes: 20,
        retry: { max_attempts: 3, backoff_minutes: [5, 15, 30] },
        stagger_seconds: [10, 30],
        catch_up: true,
      },
    },
    settings: {
      app_version: '11.1.98',
      app_version_rev: '1198',
      egress_base: 'http://127.0.0.1:8080/egress',
      log_keep: 500,
      listen: '127.0.0.1:8090',
    },
    auth: {
      initialized: false,
      username: '',
      passwordHash: '',
      denyPublic: true,
    },
    sessions: new Map(),
    loginFailures: new Map(),
    accounts: [],
    runs: [],
    push: {
      // 演示：一个只推送失败/需重登录的钉钉群机器人
      channels: [
        {
          id: 'push_7f3a9c21',
          kind: 'dingtalk',
          name: '运维群',
          enabled: true,
          events: ['failed', 'needs_relogin'],
          config: {
            webhook: 'https://oapi.dingtalk.com/robot/send?access_token=MOCK_DINGTALK_TOKEN_9f2a',
            secret: 'SECMOCK0123456789abcdef',
          },
        },
      ],
    },
  };

  const mkAccount = (a) => ({
    stats: { daily_num: 0, cgold: 0, silver: 0 },
    last_success_date: null,
    today: emptyToday(todayStr(480, bootAt)),
    running: null,
    ...a,
  });
  const main = mkAccount({
    id: 'acc_7f3a9c21',
    name: '主账号',
    kind: 'smzdm',
    enabled: true,
    cookie: 'sess=MOCK_MAIN_5f2a9c31abcd; smzdm_id=10000001; device_rid=MOCK_DEVICE_MAIN_01; pr_device_id=MOCK_PR_01',
    sk: '',
    rule: null,
    needs_relogin: false,
    cookieValid: true,
    user_id: '10000001',
    stats: { daily_num: 12, cgold: 340, silver: 5 },
    last_success_date: todayStr(480, bootAt),
  });
  const alt = mkAccount({
    id: 'acc_2b81d0f4',
    name: '备用账号',
    kind: 'smzdm',
    enabled: true,
    cookie: 'sess=MOCK_ALT_0c77e2d4beef; smzdm_id=10000002; device_rid=MOCK_DEVICE_ALT_02; pr_device_id=MOCK_PR_02',
    sk: 'MOCK_SK_9d1f4c2ewxyz',
    rule: {
      mode: 'weekly',
      time: '10:00',
      weekdays: [1, 3, 5],
      tz_offset_minutes: 480,
      jitter_minutes: 15,
      retry: { max_attempts: 2, backoff_minutes: [10] },
      stagger_seconds: [5, 15],
      catch_up: false,
    },
    needs_relogin: false,
    cookieValid: false, // 演示：Cookie 已失效
    user_id: '10000002',
    stats: { daily_num: 7, cgold: 120, silver: 2 },
    last_success_date: dateOfDay(dayIndexOf(bootAt, 480) - 1),
  });
  state.accounts.push(main, alt);

  // 历史记录：[账号, 几天前, 本地时间, 触发方式, 结果, 摘要数值]
  const tz = 480;
  const history = [
    [main, 0, '09:12', 'schedule', 'success', [12, 340, 5]],
    [main, 1, '09:11', 'schedule', 'success', [11, 328, 3]],
    [main, 2, '09:13', 'schedule', 'partial', [10, 316, 3]],
    [main, 3, '09:10', 'catch_up', 'success', [9, 304, 1]],
    [main, 4, '09:12', 'manual', 'failed', null],
    [main, 7, '09:10', 'schedule', 'needs_relogin', null],
    [alt, 1, '10:05', 'schedule', 'success', [7, 120, 2]],
    [alt, 3, '10:02', 'manual', 'failed', null],
  ];
  for (const [account, daysAgo, hhmm, trigger, outcome, nums] of history) {
    const day = dayIndexOf(bootAt, tz) - daysAgo;
    let startedAt = epochOfDay(day, hhmm, tz);
    if (startedAt > bootAt - 60) startedAt = bootAt - 60 - daysAgo * 5; // 避免"未来"的记录
    const finishedAt = startedAt + TIMELINE_SPAN;
    const summary = nums
      ? `签到成功 ${nums[0]} 天，金币 ${nums[1]}，碎银 ${nums[2]}`
      : SUMMARY[outcome]({ daily_num: 0, cgold: 0, silver: 0 });
    state.runs.push({
      id: newRunId(state),
      account_id: account.id,
      account_name: account.name,
    kind: account.kind ?? 'smzdm',
    kind_label: KIND_LABEL[account.kind ?? 'smzdm'] ?? account.kind,
      trigger,
      date: dateOfDay(day),
      started_at: startedAt,
      finished_at: finishedAt,
      state: outcome,
      summary,
      steps: buildSteps(outcome, startedAt, finishedAt),
    });
    if (daysAgo === 0 && outcome === 'success') {
      account.today = {
        date: dateOfDay(day),
        state: 'success',
        started_at: startedAt,
        finished_at: finishedAt,
        summary,
        daily_num: nums[0],
        cgold: nums[1],
        silver: nums[2],
      };
    }
  }
  state.runs.sort((a, b) => b.started_at - a.started_at);

  // 演示 running：服务"刚重启"，备用账号的补跑正在进行，数秒后因 Cookie 失效结束。
  startRun(state, alt, 'catch_up', { startedAt: bootAt - 2, durationMs: 8000 });
  return state;
}

// ---------------------------------------------------------------------------
// 视图
// ---------------------------------------------------------------------------

function buildStatus(state) {
  const t = now();
  const accounts = state.accounts.map((a) => {
    const { id, name, enabled, needs_relogin, today, next_run_at } = publicAccount(a, state);
    return { id, name, enabled, needs_relogin, today, next_run_at };
  });
  const nexts = accounts.map((a) => a.next_run_at).filter((v) => v != null);
  return {
    server_time: t,
    uptime_sec: t - state.bootAt,
    config_version: state.configVersion,
    next_run_at: nexts.length ? Math.min(...nexts) : null,
    accounts,
  };
}

function authStateView(state, req, authenticated) {
  return {
    initialized: state.auth.initialized,
    authenticated,
    deny_public: state.auth.denyPublic,
    client_lan: isLanClient(req),
    ...(authenticated ? { username: state.auth.username } : {}),
  };
}

function settingsView(state, req) {
  return {
    ...state.settings,
    username: state.auth.username,
    has_password: Boolean(state.auth.passwordHash),
    deny_public: state.auth.denyPublic,
    client_lan: isLanClient(req),
    server_time: now(),
    config_version: state.configVersion,
    version: '0.1.0',
  };
}

function exportConfig(state, redact) {
  return {
    version: 3,
    accounts: state.accounts.map((a) => ({
      id: a.id,
      name: a.name,
      enabled: a.enabled,
      cookie: redact ? mask(a.cookie) : a.cookie,
      sk: redact ? mask(a.sk) : a.sk,
      rule: a.rule,
    })),
    rules: { default: state.rules.default },
    settings: {
      ...state.settings,
      auth_username: state.auth.username,
      auth_password_hash: redact ? '' : state.auth.passwordHash,
      deny_public: state.auth.denyPublic,
    },
    push: {
      channels: state.push.channels.map((c) => ({
        id: c.id,
        kind: c.kind,
        name: c.name,
        enabled: c.enabled,
        events: c.events,
        config: Object.fromEntries(Object.entries(c.config).map(([k, v]) => [k, redact ? mask(v) : v])),
      })),
    },
  };
}

function listRuns(state, accountId, limit) {
  let list = state.runs;
  if (accountId) list = list.filter((r) => r.account_id === accountId);
  return [...list].sort((a, b) => b.started_at - a.started_at || (a.id < b.id ? 1 : -1)).slice(0, limit);
}

// ---------------------------------------------------------------------------
// 路由
// ---------------------------------------------------------------------------

const findAccount = (state, id) => {
  const a = state.accounts.find((x) => x.id === id);
  if (!a) throw new NotFound('账号不存在');
  return a;
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new BadRequest('请求体超过 1 MiB 限制'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const text = await readBody(req);
  if (!text.trim()) throw new BadRequest('请求体为空，应为 JSON');
  try {
    return JSON.parse(text);
  } catch {
    throw new BadRequest('JSON 不合法');
  }
}

function bumpVersion(state) {
  state.configVersion += 1;
}

async function handleApi(ctx, req, res, url) {
  const { state } = ctx;
  const method = req.method;
  const p = url.pathname;
  let m;

  // 「禁止公网访问」在初始化之后生效；否则首次部署会被挡在初始化页面之外。
  if (state.auth.initialized && state.auth.denyPublic && !isLanClient(req)) {
    return fail(res, 403, 'forbidden_public', '已启用「禁止公网访问」，当前仅允许局域网或本机访问');
  }

  if (method === 'GET' && p === '/api/auth/state') {
    return ok(res, authStateView(state, req, isSessionValid(state, req)));
  }
  if (method === 'POST' && p === '/api/auth/setup') {
    const body = await readJson(req);
    const { username, password } = parseAuthCredentials(body);
    if (body.deny_public !== undefined && typeof body.deny_public !== 'boolean') {
      throw new BadRequest('deny_public 必须为布尔值');
    }
    if (state.auth.initialized) throw new Conflict('管理员账号已经设置');
    const denyPublic = body.deny_public === undefined ? true : body.deny_public;
    state.auth.passwordHash = hashPassword(password);
    state.auth.username = username;
    state.auth.denyPublic = denyPublic;
    state.auth.initialized = true;
    state.sessions.clear();
    state.loginFailures.clear();
    const token = crypto.randomBytes(32).toString('hex');
    state.sessions.set(token, Date.now() + SESSION_TTL_MS);
    bumpVersion(state);
    return ok(res, authStateView(state, req, true), { 'Set-Cookie': sessionCookie(token) });
  }
  if (method === 'POST' && p === '/api/auth/login') {
    const body = await readJson(req);
    if (!state.auth.initialized) {
      return fail(res, 401, 'setup_required', '请先设置管理员用户名和密码');
    }
    const username = isStr(body.username) ? body.username.trim() : '';
    const password = isStr(body.password) ? body.password : '';
    const key = clientKey(req);
    const nowMs = Date.now();
    const failure = state.loginFailures.get(key);
    if (failure && failure.lockedUntil > nowMs) {
      const remaining = Math.ceil((failure.lockedUntil - nowMs) / 1000);
      return fail(res, 429, 'too_many_attempts', `登录尝试次数过多，请 ${remaining} 秒后再试`);
    }
    if (failure && failure.lastFailedAt + LOGIN_FAILURE_MEMORY_MS <= nowMs && failure.lockedUntil <= nowMs) {
      state.loginFailures.delete(key);
    }
    const userOk = constantTimeEqual(username, state.auth.username);
    const passOk = verifyPassword(password, state.auth.passwordHash);
    if (!userOk || !passOk) {
      const prev = state.loginFailures.get(key) || { attempts: 0, lockedUntil: 0, lastFailedAt: 0 };
      prev.attempts += 1;
      prev.lastFailedAt = nowMs;
      let message = '用户名或密码错误';
      if (prev.attempts >= MAX_LOGIN_ATTEMPTS) {
        prev.attempts = 0;
        prev.lockedUntil = nowMs + LOGIN_LOCK_MS;
        message = `用户名或密码错误；连续失败次数过多，已锁定 ${Math.floor(LOGIN_LOCK_MS / 1000)} 秒`;
      }
      state.loginFailures.set(key, prev);
      return fail(res, 401, 'invalid_credentials', message);
    }
    state.loginFailures.delete(key);
    pruneSessions(state);
    const token = crypto.randomBytes(32).toString('hex');
    state.sessions.set(token, Date.now() + SESSION_TTL_MS);
    return ok(res, authStateView(state, req, true), { 'Set-Cookie': sessionCookie(token) });
  }
  if (method === 'POST' && p === '/api/auth/logout') {
    const token = sessionToken(req);
    if (token) state.sessions.delete(token);
    return ok(res, { logged_out: true }, { 'Set-Cookie': clearSessionCookie() });
  }

  if (!state.auth.initialized) {
    return fail(res, 401, 'setup_required', '请先设置管理员用户名和密码');
  }
  if (!isSessionValid(state, req)) {
    return fail(res, 401, 'unauthorized', '请先登录');
  }

  if (method === 'GET' && p === '/api/status') return ok(res, buildStatus(state));

  if (method === 'GET' && p === '/api/kinds') {
    return ok(res, Object.entries(KIND_LABEL).map(([kind, label]) => ({ kind, label })));
  }
  if (p === '/api/accounts') {
    if (method === 'GET') return ok(res, state.accounts.map((a) => publicAccount(a, state)));
    if (method === 'POST') {
      const input = parseAccountInput(await readJson(req), { create: true });
      if (input.kind !== undefined && !(input.kind in KIND_LABEL)) throw new BadRequest(`暂不支持的签到类型：${input.kind}`);
      const account = {
        id: newAccountId(state),
        name: input.name,
        kind: input.kind ?? 'smzdm',
        enabled: input.enabled,
        cookie: input.cookie,
        sk: input.sk,
        rule: input.rule,
        needs_relogin: false,
        cookieValid: true,
        user_id: String(10000000 + ((state.seq * 7919) % 89999999)),
        running: null,
        stats: { daily_num: 0, cgold: 0, silver: 0 },
        last_success_date: null,
        today: emptyToday(todayStr(tzOf({ rule: input.rule }, state))),
      };
      state.accounts.push(account);
      bumpVersion(state);
      return ok(res, publicAccount(account, state));
    }
    throw new NotFound('接口不存在或请求方法不支持');
  }

  if ((m = /^\/api\/accounts\/([A-Za-z0-9_-]+)$/.exec(p))) {
    const account = findAccount(state, m[1]);
    if (method === 'PUT') {
      const input = parseAccountInput(await readJson(req), { create: false });
      if (input.kind !== undefined && input.kind !== (account.kind ?? 'smzdm')) throw new BadRequest('签到类型创建后不可更改');
      account.name = input.name;
      account.enabled = input.enabled;
      if (input.cookie) {
        account.cookie = input.cookie; // 空串/省略：保持不变
        account.cookieValid = true;
        account.needs_relogin = false;
      }
      if (input.clear_sk) account.sk = ''; // clear_sk 优先于 sk
      else if (input.sk) account.sk = input.sk;
      account.rule = input.rule;
      bumpVersion(state);
      return ok(res, publicAccount(account, state));
    }
    if (method === 'DELETE') {
      if (account.running) throw new Conflict('账号正在运行中，无法删除');
      state.accounts = state.accounts.filter((a) => a !== account);
      bumpVersion(state);
      return ok(res, { deleted: true });
    }
    throw new NotFound('接口不存在或请求方法不支持');
  }

  if ((m = /^\/api\/accounts\/([A-Za-z0-9_-]+)\/(test|run)$/.exec(p))) {
    if (method !== 'POST') throw new NotFound('接口不存在或请求方法不支持');
    const account = findAccount(state, m[1]);
    if (m[2] === 'test') return ok(res, await testAccount(account));
    startRun(state, account, 'manual');
    return ok(res, { queued: true });
  }

  if (p === '/api/rules') {
    if (method === 'GET') return ok(res, { default: state.rules.default });
    if (method === 'PUT') {
      const body = await readJson(req);
      if (!body || typeof body !== 'object' || !body.default || typeof body.default !== 'object') {
        throw new BadRequest('请求体应为 {"default": Rule}');
      }
      const rule = validateRule(body.default);
      state.rules.default = rule;
      bumpVersion(state);
      return ok(res, { default: rule });
    }
    throw new NotFound('接口不存在或请求方法不支持');
  }

  if (method === 'GET' && p === '/api/rules/preview') {
    const raw = url.searchParams.get('count');
    let count = raw == null ? 5 : Number(raw);
    if (!Number.isInteger(count) || count < 1 || count > 50) throw new BadRequest('count 取值范围为 1..50');
    return ok(res, { runs: previewRuns(state.rules.default, count, now()) });
  }

  if (method === 'GET' && p === '/api/runs') {
    const rawLimit = url.searchParams.get('limit');
    let limit = rawLimit == null ? 50 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new BadRequest('limit 取值范围为 1..1000');
    const account = url.searchParams.get('account');
    return ok(res, listRuns(state, account, limit));
  }

  if (method === 'GET' && (m = /^\/api\/runs\/([A-Za-z0-9_-]+)$/.exec(p))) {
    const run = state.runs.find((r) => r.id === m[1]);
    if (!run) throw new NotFound('运行记录不存在');
    return ok(res, run);
  }

  if (p === '/api/settings') {
    if (method === 'GET') return ok(res, settingsView(state, req));
    if (method === 'PUT') {
      const parsed = parseSettingsInput(await readJson(req));
      const { username, password, deny_public, ...plainSettings } = parsed;
      Object.assign(state.settings, plainSettings);
      let credentialsChanged = false;
      if (username !== undefined && username !== state.auth.username) {
        state.auth.username = username;
        credentialsChanged = true;
      }
      if (password !== undefined) {
        state.auth.passwordHash = hashPassword(password);
        credentialsChanged = true;
      }
      if (deny_public !== undefined) state.auth.denyPublic = deny_public;
      if (credentialsChanged) {
        const keep = sessionToken(req);
        for (const token of [...state.sessions.keys()]) {
          if (token !== keep) state.sessions.delete(token);
        }
      }
      bumpVersion(state);
      return ok(res, settingsView(state, req));
    }
    throw new NotFound('接口不存在或请求方法不支持');
  }

  if (p === '/api/push') {
    if (method === 'GET') {
      return ok(res, {
        kinds: PUSH_KINDS.map((k) => ({ kind: k.kind, label: k.label, fields: k.fields.map((f) => ({ ...f })) })),
        channels: state.push.channels.map(publicPushChannel),
      });
    }
    if (method === 'POST') {
      const input = parsePushInput(await readJson(req), { create: true });
      const channel = {
        id: newPushChannelId(state),
        kind: input.kind,
        name: input.name,
        enabled: input.enabled,
        events: input.events,
        config: input.config,
      };
      validatePushChannelFields(channel.kind, channel.config);
      state.push.channels.push(channel);
      bumpVersion(state);
      return ok(res, publicPushChannel(channel));
    }
    throw new NotFound('接口不存在或请求方法不支持');
  }

  if ((m = /^\/api\/push\/([A-Za-z0-9_-]+)(?:\/(test))?$/.exec(p))) {
    const channel = state.push.channels.find((c) => c.id === m[1]);
    if (!channel) throw new NotFound('推送渠道不存在');
    if (m[2] === 'test') {
      if (method !== 'POST') throw new NotFound('接口不存在或请求方法不支持');
      await sleep(600); // 模拟一次到钉钉的往返
      const delivered = !String(channel.config.webhook).toLowerCase().includes('invalid');
      return ok(
        res,
        delivered
          ? { ok: true, message: '测试消息已发送，请到群内查看（mock：未真正发送）' }
          : { ok: false, message: '推送失败：钉钉返回错误（errcode 310000）：keywords not in content（mock）' },
      );
    }
    if (method === 'PUT') {
      const input = parsePushInput(await readJson(req), { create: false });
      if (input.kind && input.kind !== channel.kind) throw new BadRequest('推送方式创建后不可更改');
      const config = { ...channel.config };
      for (const key of input.clearFields) config[key] = '';
      Object.assign(config, input.config);
      validatePushChannelFields(channel.kind, config);
      channel.name = input.name;
      channel.enabled = input.enabled;
      channel.events = input.events;
      channel.config = config;
      bumpVersion(state);
      return ok(res, publicPushChannel(channel));
    }
    if (method === 'DELETE') {
      state.push.channels = state.push.channels.filter((c) => c !== channel);
      bumpVersion(state);
      return ok(res, { deleted: true });
    }
    throw new NotFound('接口不存在或请求方法不支持');
  }

  if (method === 'GET' && p === '/api/export') {
    const redact = url.searchParams.get('redact') === '1';
    return ok(res, exportConfig(state, redact));
  }

  if (method === 'POST' && p === '/api/import') {
    const body = await readJson(req);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequest('配置必须是 JSON 对象');
    if (!Array.isArray(body.accounts)) throw new BadRequest('缺少 accounts 数组');
    if (!body.rules || typeof body.rules !== 'object') throw new BadRequest('缺少 rules');
    if (!body.settings || typeof body.settings !== 'object') throw new BadRequest('缺少 settings');
    const defaultRule = validateRule(body.rules.default);
    const parsedSettings = parseSettingsInput(body.settings);
    const { username, password, deny_public, ...plainSettings } = parsedSettings;
    const accounts = body.accounts.map((raw, i) => {
      if (!raw || typeof raw !== 'object') throw new BadRequest(`accounts[${i}] 必须是对象`);
      const name = isStr(raw.name) ? raw.name.trim() : '';
      if (!name) throw new BadRequest(`accounts[${i}] 缺少 name`);
      const cookie = isStr(raw.cookie) ? raw.cookie.trim() : '';
      if (!cookie) throw new BadRequest(`accounts[${i}] 缺少 cookie`);
      const rule = raw.rule == null ? null : validateRule(raw.rule);
      return {
        id: isStr(raw.id) && raw.id ? raw.id : newAccountId(state),
        name,
        enabled: raw.enabled === undefined ? true : raw.enabled === true,
        cookie,
        sk: isStr(raw.sk) ? raw.sk.trim() : '',
        rule,
        needs_relogin: false,
        cookieValid: true,
        user_id: String(10000000 + i),
        running: null,
        stats: { daily_num: 0, cgold: 0, silver: 0 },
        last_success_date: null,
        today: emptyToday(todayStr(rule ? rule.tz_offset_minutes : defaultRule.tz_offset_minutes)),
      };
    });
    const ids = new Set(accounts.map((a) => a.id));
    if (ids.size !== accounts.length) throw new BadRequest('导入的账号 id 重复');
    state.accounts = accounts;
    state.rules.default = defaultRule;
    state.settings = {
      ...state.settings,
      ...plainSettings,
      ...(isStr(body.settings.listen) && body.settings.listen ? { listen: body.settings.listen } : {}),
    };
    let authChanged = false;
    if (isStr(body.settings.auth_username)) {
      const username = body.settings.auth_username.trim();
      if (username && username !== state.auth.username) {
        state.auth.username = username;
        authChanged = true;
      }
    }
    if (isStr(body.settings.auth_password_hash) && body.settings.auth_password_hash) {
      if (!body.settings.auth_password_hash.startsWith('pbkdf2_sha256$')) {
        throw new BadRequest('登录密码哈希格式不合法');
      }
      state.auth.passwordHash = body.settings.auth_password_hash;
      authChanged = true;
    }
    if (typeof body.settings.deny_public === 'boolean') state.auth.denyPublic = body.settings.deny_public;
    if (username !== undefined) {
      state.auth.username = username;
      authChanged = true;
    }
    if (password !== undefined) {
      state.auth.passwordHash = hashPassword(password);
      authChanged = true;
    }
    if (deny_public !== undefined) state.auth.denyPublic = deny_public;
    state.auth.initialized = Boolean(state.auth.username && state.auth.passwordHash);
    if (authChanged) state.sessions.clear();
    state.runs = [];
    // 推送渠道：文件没有 push.channels 时保留现有渠道；有则整体替换，
    // 其中脱敏值（****xxxx）按渠道 id + 字段名取回当前真实值。
    if (body.push && Array.isArray(body.push.channels)) {
      const current = new Map(state.push.channels.map((c) => [c.id, c]));
      state.push.channels = body.push.channels.map((raw, i) => {
        if (!raw || typeof raw !== 'object') throw new BadRequest(`push.channels[${i}] 必须是对象`);
        const kind = isStr(raw.kind) ? raw.kind : '';
        if (!PUSH_KINDS.some((k) => k.kind === kind)) throw new BadRequest(`暂不支持的推送方式：${kind}`);
        const name = isStr(raw.name) ? raw.name : '';
        if (!name.trim()) throw new BadRequest(`push.channels[${i}] 缺少 name`);
        const config = raw.config === undefined ? {} : raw.config;
        if (!config || typeof config !== 'object' || Array.isArray(config)) throw new BadRequest(`push.channels[${i}].config 必须为对象`);
        const channel = {
          id: isStr(raw.id) && raw.id ? raw.id : newPushChannelId(state),
          kind,
          name: name.trim(),
          enabled: raw.enabled === undefined ? true : raw.enabled === true,
          events: raw.events === undefined ? [...PUSH_EVENTS] : validatePushEvents(raw.events),
          config: {},
        };
        const prev = current.get(channel.id);
        for (const [key, value] of Object.entries(config)) {
          if (!isStr(value)) throw new BadRequest(`推送配置项 ${key} 必须为字符串`);
          channel.config[key] = isMaskedValue(value) && prev ? prev.config[key] ?? '' : value;
        }
        if (Object.values(channel.config).some(isMaskedValue)) {
          throw new BadRequest('推送渠道配置只有脱敏值，当前没有可恢复的原值；请在已配置该渠道的实例上导入，或改用未脱敏的导出文件');
        }
        validatePushChannelFields(channel.kind, channel.config);
        return channel;
      });
    }
    bumpVersion(state);
    return ok(res, { imported: true });
  }

  throw new NotFound('接口不存在');
}

// ---------------------------------------------------------------------------
// HTTP 基础：信封、静态文件
// ---------------------------------------------------------------------------

function send(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}
const ok = (res, data, headers) => send(res, 200, { ok: true, data }, headers);
const fail = (res, status, code, message, headers) => send(res, status, { ok: false, error: { code, message } }, headers);

function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

async function serveStatic(ctx, req, res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  let decoded;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    return sendText(res, 400, 'Bad Request');
  }
  const file = path.normalize(path.join(ctx.distDir, decoded));
  if (!file.startsWith(ctx.distDir + path.sep)) return sendText(res, 403, 'Forbidden');
  let st;
  try {
    st = await stat(file);
    if (!st.isFile()) throw new Error('not a file');
  } catch {
    const hint = rel === '/index.html' ? '（请先在 web/ 执行 pnpm build）' : '';
    return sendText(res, 404, `Not Found: ${rel}${hint}`);
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': st.size,
    'Cache-Control': 'no-cache',
  });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
}

/**
 * 创建并启动 mock 服务器。返回 http.Server（已调用 listen）。
 * @param {{port?: number, host?: string, distDir?: string, log?: boolean}} opts
 */
export function startMock({ port = 8090, host = '127.0.0.1', distDir = DEFAULT_DIST, log = false } = {}) {
  const ctx = { state: createInitialState(), distDir, log };

  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        await handleApi(ctx, req, res, url);
        if (log) console.log(`[mock] ${req.method} ${req.url} → ${res.statusCode} (${Date.now() - started}ms)`);
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendText(res, 405, 'Method Not Allowed');
      }
      await serveStatic(ctx, req, res, url.pathname);
      if (log) console.log(`[mock] ${req.method} ${req.url} → ${res.statusCode}`);
    } catch (e) {
      if (e instanceof HttpError) {
        if (!res.headersSent) fail(res, e.status, e.code, e.message);
        if (log) console.log(`[mock] ${req.method} ${req.url} → ${e.status} ${e.code}: ${e.message}`);
        return;
      }
      console.error('[mock] 内部错误：', e);
      if (!res.headersSent) fail(res, 500, 'internal', '内部错误');
      else res.end();
    }
  });
  server.listen(port, host);
  return server;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 8090);
  const host = process.env.HOST || '127.0.0.1';
  const server = startMock({ port, host, log: true });
  server.on('error', (e) => {
    console.error(`[mock] 启动失败：${e.code === 'EADDRINUSE' ? `端口 ${port} 已被占用` : e.message}`);
    process.exit(1);
  });
  server.on('listening', () => {
    console.log(`[mock] 已启动：http://${host}:${port}/  （静态目录 ${DEFAULT_DIST}，数据在内存中，重启即重置）`);
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
