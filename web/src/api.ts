/**
 * /api 的类型定义（逐字段对应 docs/api.md）与 fetch 封装。
 * 前端只依赖 docs/api.md；字段名必须与契约一致，不要在这里"顺手改名"。
 */

// ---------- 数据结构 ----------

export type RuleMode = 'daily' | 'weekly';
export type TodayRunState = 'none' | 'running' | 'success' | 'partial' | 'failed' | 'needs_relogin';
export type RunState = 'running' | 'success' | 'partial' | 'failed' | 'needs_relogin';
export type RunTrigger = 'schedule' | 'manual' | 'catch_up' | 'retry';
export type StepState = 'success' | 'failed' | 'skipped';

export interface RetryRule {
  max_attempts: number;
  backoff_minutes: number[];
}

export interface Rule {
  mode: RuleMode;
  /** HH:MM，规则时区的本地时间 */
  time: string;
  /** 0–6，0=周日；仅 weekly 生效 */
  weekdays?: number[];
  tz_offset_minutes: number;
  jitter_minutes: number;
  retry: RetryRule;
  /** [最小, 最大] 多账号间隔 */
  stagger_seconds: [number, number];
  catch_up: boolean;
}

/** 账号今日状态。state 为 none/running 时，时间与数值字段可能为 null 或缺省。 */
export interface Today {
  date: string;
  state: TodayRunState;
  started_at: number | null;
  finished_at: number | null;
  summary: string;
  daily_num: number | null;
  cgold: number | null;
  silver: number | null;
}

/** 签到类型（kind → 中文标签），由 GET /api/kinds 提供；V1 只有 smzdm。 */
export interface Kind {
  kind: string;
  label: string;
}

export interface Account {
  id: string;
  name: string;
  /** 签到类型，如 smzdm；创建后不可更改 */
  kind: string;
  kind_label?: string;
  enabled: boolean;
  /** **** + 末 4 位；未设置为空串 */
  cookie_masked: string;
  has_sk: boolean;
  sk_masked: string;
  /** null 表示使用默认规则 */
  rule: Rule | null;
  needs_relogin: boolean;
  today: Today;
  /** 账号禁用或需重新登录时为 null */
  next_run_at: number | null;
}

/** 新增/修改账号。PUT 时 cookie 省略或空串表示保持不变；clear_sk=true 清除 sk。 */
export interface AccountInput {
  name: string;
  /** 仅创建时生效；省略为 smzdm */
  kind?: string;
  enabled: boolean;
  cookie?: string;
  sk?: string;
  rule: Rule | null;
  clear_sk?: boolean;
}

export interface RunStep {
  name: string;
  started_at: number | null;
  finished_at: number | null;
  state: StepState;
  http_status: number | null;
  /** 站点返回的 error_code 原样（可能是数字或字符串）；无则为 null */
  error_code: string | number | null;
  message: string;
}

export interface Run {
  id: string;
  account_id: string;
  account_name: string;
  /** 签到类型快照，如 smzdm */
  kind: string;
  kind_label?: string;
  trigger: RunTrigger;
  date: string;
  started_at: number;
  /** 运行中为 null */
  finished_at: number | null;
  state: RunState;
  summary: string;
  steps: RunStep[];
}

export interface Settings {
  app_version: string;
  app_version_rev: string;
  egress_base: string;
  log_keep: number;
  /** 管理界面登录用户名 */
  username: string;
  /** 是否已设置登录密码（密码本身不返回） */
  has_password: boolean;
  /** 是否禁止从公网访问管理界面 */
  deny_public: boolean;
  /** 当前请求是否来自局域网/本机（只读） */
  client_lan: boolean;
  /** 以下只读 */
  listen: string;
  server_time: number;
  config_version: number;
  version: string;
}

/** PUT /api/settings 接受的可写字段；password 省略或空串表示不修改。 */
export interface SettingsInput {
  app_version: string;
  app_version_rev: string;
  egress_base: string;
  log_keep: number;
  username: string;
  password?: string;
  deny_public: boolean;
}

/** 登录/初始化状态（GET /api/auth/state，无需登录）。 */
export interface AuthState {
  initialized: boolean;
  authenticated: boolean;
  deny_public: boolean;
  client_lan: boolean;
  /** 仅已登录时返回 */
  username?: string;
}

export interface AuthSetupInput {
  username: string;
  password: string;
  deny_public: boolean;
}

export interface StatusAccount {
  id: string;
  name: string;
  kind: string;
  kind_label?: string;
  enabled: boolean;
  needs_relogin: boolean;
  today: Today;
  next_run_at: number | null;
}

export interface Status {
  server_time: number;
  uptime_sec: number;
  config_version: number;
  next_run_at: number | null;
  accounts: StatusAccount[];
}

/** 测试连接结果：ok=false 为网络/代理错误；logged_in=false 为 Cookie 失效。 */
export interface TestResult {
  ok: boolean;
  logged_in: boolean;
  user_id?: string | null;
  message: string;
  card?: { checkin_days: number; continue_reward: boolean } | null;
}

export interface Envelope<T> {
  ok: boolean;
  data?: T;
  error?: { code?: string; message?: string };
}

/** 会话失效/需要重新认证时派发，由应用入口统一回到登录或初始化页。 */
export const AUTH_REQUIRED_EVENT = 'sci-auth-required';

// ---------- fetch 封装 ----------

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

export interface RequestOptions {
  /** 外部取消信号 */
  signal?: AbortSignal;
  /** 超时毫秒，默认 15000 */
  timeoutMs?: number;
}

/** API 前缀：页面与 /api 同源，用相对路径以兼容子路径部署。 */
const API_BASE = 'api';

function isEnvelope(v: unknown): v is Envelope<unknown> {
  return typeof v === 'object' && v !== null && typeof (v as { ok?: unknown }).ok === 'boolean';
}

async function request<T>(method: string, path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, opts.timeoutMs ?? 15000);
  const onAbort = () => controller.abort();
  opts.signal?.addEventListener('abort', onAbort);

  try {
    let res: Response;
    try {
      res = await fetch(`${API_BASE}${path}`, {
        method,
        credentials: 'same-origin',
        headers:
          body === undefined
            ? { Accept: 'application/json' }
            : { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        cache: 'no-store',
      });
    } catch (e) {
      if (timedOut) throw new ApiError('timeout', '请求超时，请稍后重试', 0);
      if (opts.signal?.aborted) throw new ApiError('aborted', '请求已取消', 0);
      throw new ApiError('network', `无法连接服务器（${e instanceof Error ? e.message : '网络错误'}）`, 0);
    }

    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!isEnvelope(json)) {
      throw new ApiError(
        'bad_response',
        text.trim() ? `HTTP ${res.status}：响应不是有效的 JSON 信封` : `HTTP ${res.status}：空响应`,
        res.status,
      );
    }
    if (!json.ok) {
      const code = json.error?.code ?? 'unknown';
      notifyAuthRequired(code, path);
      throw new ApiError(
        code,
        json.error?.message ?? `请求失败（HTTP ${res.status}）`,
        res.status,
      );
    }
    return json.data as T;
  } finally {
    window.clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * 全局会话失效通知：除登录状态查询外，任何接口返回未登录/需要初始化/公网禁止访问
 * 都通知应用入口重新引导（刷新后落到登录/初始化/禁止访问页面）。
 */
function notifyAuthRequired(code: string, path: string): void {
  if (path === '/auth/state') return;
  if (code !== 'unauthorized' && code !== 'setup_required' && code !== 'forbidden_public') return;
  window.dispatchEvent(new CustomEvent(AUTH_REQUIRED_EVENT, { detail: { code } }));
}

// ---------- 接口 ----------

export const getAuthState = () => request<AuthState>('GET', '/auth/state');
export const setupAuth = (input: AuthSetupInput) =>
  request<AuthState>('POST', '/auth/setup', input, { timeoutMs: 30000 });
export const login = (username: string, password: string) =>
  request<AuthState>('POST', '/auth/login', { username, password }, { timeoutMs: 30000 });
export const logout = () => request<{ logged_out: boolean }>('POST', '/auth/logout');

export const getStatus = () => request<Status>('GET', '/status');
export const listKinds = () => request<Kind[]>('GET', '/kinds');
export const listAccounts = () => request<Account[]>('GET', '/accounts');
export const createAccount = (input: AccountInput) => request<Account>('POST', '/accounts', input);
export const updateAccount = (id: string, input: AccountInput) =>
  request<Account>('PUT', `/accounts/${encodeURIComponent(id)}`, input);
export const deleteAccount = (id: string) => request<{ deleted: boolean }>('DELETE', `/accounts/${encodeURIComponent(id)}`);
export const testAccount = (id: string, signal?: AbortSignal) =>
  request<TestResult>('POST', `/accounts/${encodeURIComponent(id)}/test`, undefined, { signal, timeoutMs: 30000 });
export const runAccount = (id: string) => request<{ queued: boolean }>('POST', `/accounts/${encodeURIComponent(id)}/run`);

export interface RulesResponse {
  default: Rule;
}
export const getRules = () => request<RulesResponse>('GET', '/rules');
export const putRules = (rule: Rule) => request<RulesResponse>('PUT', '/rules', { default: rule });
export const previewRules = (count = 5) => request<{ runs: number[] }>('GET', `/rules/preview?count=${count}`);

export interface ListRunsOptions {
  account?: string;
  limit?: number;
}
export const listRuns = (opts: ListRunsOptions = {}) => {
  const q = new URLSearchParams();
  if (opts.account) q.set('account', opts.account);
  q.set('limit', String(opts.limit ?? 50));
  return request<Run[]>('GET', `/runs?${q.toString()}`);
};
export const getRun = (id: string) => request<Run>('GET', `/runs/${encodeURIComponent(id)}`);

export const getSettings = () => request<Settings>('GET', '/settings');
export const putSettings = (input: SettingsInput) => request<Settings>('PUT', '/settings', input);

// ---------- 推送 ----------

/** 推送事件：签到运行结束后的结果（即 RunState 去掉 running）。 */
export type PushEvent = 'success' | 'partial' | 'failed' | 'needs_relogin';

/** 某种推送方式的配置字段声明；前端据此动态渲染表单，新增推送方式无需改页面。 */
export interface PushField {
  key: string;
  label: string;
  required: boolean;
  /** 凭据字段：读取接口只返回 `****` + 末 4 位；编辑时留空表示保持不变 */
  secret: boolean;
  placeholder: string;
  hint: string;
}

/** 推送方式（kind → 中文标签 + 字段声明），由 GET /api/push 提供；目前只有钉钉机器人。 */
export interface PushKind {
  kind: string;
  label: string;
  fields: PushField[];
}

/** 推送渠道（读取视图）。config 的值按字段声明脱敏。 */
export interface PushChannel {
  id: string;
  kind: string;
  kind_label?: string;
  name: string;
  enabled: boolean;
  events: PushEvent[];
  /** 字段名 → 值（凭据为 `****` + 末 4 位，未设置为空串） */
  config: Record<string, string>;
}

/** 新增/修改推送渠道。config 中省略、空串或 `****` 开头的值表示保持不变；clear_fields 清除已保存的值。 */
export interface PushChannelInput {
  name: string;
  /** 仅创建时生效 */
  kind?: string;
  enabled: boolean;
  events: PushEvent[];
  config: Record<string, string>;
  clear_fields?: string[];
}

export interface PushResponse {
  kinds: PushKind[];
  channels: PushChannel[];
}

/** 测试推送结果：ok=false 为发送失败（message 为可直接展示的原因）。 */
export interface PushTestResult {
  ok: boolean;
  message: string;
}

export const getPush = () => request<PushResponse>('GET', '/push');
export const createPushChannel = (input: PushChannelInput) => request<PushChannel>('POST', '/push', input);
export const updatePushChannel = (id: string, input: PushChannelInput) =>
  request<PushChannel>('PUT', `/push/${encodeURIComponent(id)}`, input);
export const deletePushChannel = (id: string) => request<{ deleted: boolean }>('DELETE', `/push/${encodeURIComponent(id)}`);
export const testPushChannel = (id: string) =>
  request<PushTestResult>('POST', `/push/${encodeURIComponent(id)}/test`, undefined, { timeoutMs: 30000 });

/** 导出配置并返回 Blob（失败时抛 ApiError）。 */
export async function exportConfig(redact: boolean): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/export${redact ? '?redact=1' : ''}`, {
      cache: 'no-store',
      credentials: 'same-origin',
    });
  } catch (e) {
    throw new ApiError('network', `无法连接服务器（${e instanceof Error ? e.message : '网络错误'}）`, 0);
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (isEnvelope(json) && !json.ok) {
    const code = json.error?.code ?? 'unknown';
    notifyAuthRequired(code, '/export');
    throw new ApiError(code, json.error?.message ?? `导出失败（HTTP ${res.status}）`, res.status);
  }
  if (!res.ok) throw new ApiError('http', `导出失败（HTTP ${res.status}）`, res.status);
  // 接口成功时返回 { ok: true, data: 配置 }；导出的文件只保存配置本身，方便直接导入。
  const config = isEnvelope(json) ? json.data : json;
  return new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
}

export const importConfig = (config: unknown) => {
  // 兼容旧版导出的信封文件 {ok:true,data:配置}。
  const payload = isEnvelope(config) && config.ok ? config.data : config;
  return request<{ imported: boolean }>('POST', '/import', payload, { timeoutMs: 30000 });
};
