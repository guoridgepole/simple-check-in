# 管理 API 契约（v1）

Rattle 进程在 `127.0.0.1:8090` 提供 JSON API；nginx 把 `/api/` 反代到它，并直接托管静态页面。
前端只依赖本文件。后端实现必须与本文件逐字段一致。

管理界面必须登录后使用：除 `/api/auth/*` 外，所有接口都要求有效的 `sci_session` 会话 Cookie。
首次部署（尚未设置用户名和密码）时，除认证接口外一律返回 `401 setup_required`，前端必须先展示
「初始化管理员账号」页面。

## 约定

- 请求/响应均为 JSON（UTF-8），`Content-Type: application/json`。
- 时间一律为 Unix 秒（整数）；日期为 `YYYY-MM-DD`（规则指定的时区）。
- **统一信封**：成功 `{"ok": true, "data": ...}`；失败 `{"ok": false, "error": {"code": "...", "message": "..."}}`。
- HTTP 状态码：200 成功；400 请求不合法；401 未登录/需要初始化/凭据错误；403 公网访问被禁止；
  404 不存在；409 冲突（如正在运行）；429 登录尝试过于频繁；500 内部错误。失败时也带信封。
- 所有输入校验失败返回 400，`code = "bad_request"`，`message` 为可直接展示的中文。
- Cookie、sk 等凭据**只在写入时出现**，任何读取接口都只返回脱敏值（`****` + 末 4 位，未设置则空串）。
- 登录口令只以 `pbkdf2_sha256` 哈希保存，任何读取接口都不返回哈希或明文。

## 认证与访问控制

### 认证流程

1. 前端启动时调用 `GET /api/auth/state`（无需登录）判断状态；
2. `initialized = false`：展示初始化页，提交 `POST /api/auth/setup` 设置用户名、密码与
   `deny_public`，成功后服务端返回 `Set-Cookie` 并自动登录；
3. `initialized = true` 且 `authenticated = false`：展示登录页，提交
   `POST /api/auth/login`，成功后返回 `Set-Cookie`；
4. 之后所有请求自动携带 `sci_session` Cookie；`POST /api/auth/logout` 清除会话与 Cookie。

- Cookie 属性：`HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`（7 天）。会话保存在内存中，
  进程重启后需要重新登录。
- 口令哈希：`pbkdf2_sha256$<迭代次数>$<盐十六进制>$<摘要十六进制>`（PBKDF2-HMAC-SHA256，16 字节盐）。
- 登录失败按客户端地址限速：15 分钟内连续失败 5 次后锁定 5 分钟，返回 429。
- 修改/导入用户名或密码会吊销其他会话；初始化、导入新凭据会清空全部会话。

### AuthState

```json
{
  "initialized": true,
  "authenticated": true,
  "deny_public": true,
  "client_lan": true,
  "username": "admin"
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| initialized | bool | 是否已设置管理员用户名和密码 |
| authenticated | bool | 当前请求是否携带有效会话 |
| deny_public | bool | 是否开启「禁止公网访问」，首次部署默认 `true` |
| client_lan | bool | 当前请求是否来自局域网/本机（见下） |
| username | string | 仅 `authenticated = true` 时返回 |

### 「禁止公网访问」判定

- 默认开启（`deny_public = true`）。**未初始化时该开关不生效**，否则首次部署无法从公网打开
  设置页完成初始化；初始化完成后立即生效。
- 客户端地址取 TCP 对端地址；若对端是内网地址且请求带 `X-Real-IP`（由 nginx 覆盖设置），
  则要求 `X-Real-IP` 也必须是内网地址，二者任一为公网即拒绝。无法解析也按公网处理。
- 视为内网的地址：IPv4 回环、RFC1918 私网（10/8、172.16/12、192.168/16）、链路本地
  （169.254/16）、运营商级 NAT（100.64/10）；IPv6 回环、ULA（fc00::/7）、链路本地（fe80::/10）
  及 IPv4 映射地址。
- 生效范围内所有接口（含 `/api/auth/state`）返回 `403 forbidden_public`；nginx 还会用
  `auth_request` 直接拦截静态页面。前端据此展示「禁止公网访问」提示页。
- 可在局域网访问时，通过 `PUT /api/settings` 关闭；`Settings.client_lan` 可用于提示公网用户
  开启该开关会立即失去访问。

## 数据结构

### Rule（签到时间规则）

```json
{
  "mode": "daily",
  "time": "09:10",
  "weekdays": [1, 2, 3, 4, 5, 6],
  "tz_offset_minutes": 480,
  "jitter_minutes": 20,
  "retry": { "max_attempts": 3, "backoff_minutes": [5, 15, 30] },
  "stagger_seconds": [10, 30],
  "catch_up": true
}
```

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| mode | `"daily"` \| `"weekly"` | 必填 | weekly 时按 weekdays 过滤 |
| time | string | `HH:MM`，必填 | 规则时区的本地时间 |
| weekdays | int[] | 0–6，0=周日；仅 weekly | 缺省为 1..6 |
| tz_offset_minutes | int | -720..840 | 默认 480（+08:00） |
| jitter_minutes | int | 0..180 | 到点后随机延迟 0..N 分钟 |
| retry.max_attempts | int | 1..6 | 仅网络错误重试 |
| retry.backoff_minutes | int[] | 1..6 个，每个 1..1440 | 第 i 次重试前等待 |
| stagger_seconds | [int, int] | 0 ≤ a ≤ b ≤ 3600 | 多账号间隔 |
| catch_up | bool | | 重启后错过当日时间则补跑 |

### Account（账号）

```json
{
  "id": "acc_7f3a9c21",
  "name": "主账号",
  "kind": "smzdm",
  "kind_label": "什么值得买",
  "enabled": true,
  "cookie_masked": "****abcd",
  "has_sk": false,
  "sk_masked": "",
  "rule": null,
  "needs_relogin": false,
  "today": {
    "date": "2026-12-22",
    "state": "success",
    "started_at": 1767501000,
    "finished_at": 1767501060,
    "summary": "签到成功 12 天，金币 340，碎银 5",
    "daily_num": 12,
    "cgold": 340,
    "silver": 5
  },
  "next_run_at": 1767587400
}
```

- `today.state`：`none` | `running` | `success` | `partial` | `failed` | `needs_relogin`。
- `partial`：签到成功但后续步骤（奖励/经验）失败。
- `kind`：签到类型（`smzdm` = 什么值得买，V1 仅此一种），**创建后不可更改**；`kind_label` 为中文标签。
- `rule` 为 `null` 表示使用默认规则。
- `next_run_at`：按规则（含抖动前）算出的下一次时间；账号禁用或需重新登录时为 `null`。

### AccountInput（新增/修改）

```json
{ "name": "主账号", "kind": "smzdm", "enabled": true, "cookie": "sess=...; smzdm_id=...", "sk": "", "rule": null, "clear_sk": false }
```

- `kind`：仅创建时生效，省略为 `smzdm`；修改时传入不同的值返回 400。

- `cookie`：POST 必填；PUT 时省略或空串表示**保持不变**。
- `sk`：可选；PUT 时空串表示保持不变；`clear_sk: true` 清除。
- 返回 `Account`。

### Run（一次运行）

```json
{
  "id": "run_01J8Z9K2",
  "account_id": "acc_7f3a9c21",
  "account_name": "主账号",
  "kind": "smzdm",
  "kind_label": "什么值得买",
  "trigger": "schedule",
  "date": "2026-12-22",
  "started_at": 1767501000,
  "finished_at": 1767501060,
  "state": "success",
  "summary": "签到成功 12 天，金币 340，碎银 5",
  "steps": [
    {
      "name": "checkin",
      "started_at": 1767501012,
      "finished_at": 1767501013,
      "state": "success",
      "http_status": 200,
      "error_code": "0",
      "message": ""
    }
  ]
}
```

- `kind` / `kind_label`：运行时账号的签到类型快照（账号删除后记录仍可读）；旧记录缺省为 `smzdm`。
- `trigger`：`schedule` | `manual` | `catch_up` | `retry`（网络错误后的自动重试）。
- `state`：`running` | `success` | `partial` | `failed` | `needs_relogin`。
- `steps[].name`：由签到类型决定；`smzdm` 为 `show_view` | `checkin` | `all_reward` | `extra_reward` | `vip`。
- `steps[].state`：`success` | `failed` | `skipped`。
- `error_code`：值得买返回的 `error_code`（原样，可能是数字或字符串）；无则为 `null`。
- `message`：人类可读说明，**不含任何凭据**。

### Settings

```json
{
  "app_version": "11.1.98",
  "app_version_rev": "1198",
  "egress_base": "http://127.0.0.1:8080/egress",
  "log_keep": 500,
  "username": "admin",
  "has_password": true,
  "deny_public": true,
  "client_lan": true,
  "listen": "127.0.0.1:8090",
  "server_time": 1767501000,
  "config_version": 3,
  "version": "0.1.0"
}
```

`GET` 返回全部；`PUT` 接受可写字段：`app_version`、`app_version_rev`（非空）、
`egress_base` 或 `proxy_host`（非空）、`log_keep`（10..100000）、`username`（非空，≤64 字符）、
`password`（省略或空串表示不修改；非空时最多 256 字节且不能全为空白）、`deny_public`（布尔）。
`has_password`、`client_lan`、`listen`、`server_time`、`config_version`、`version` 只读。
`PUT` 可只提交要修改的字段。

### PushKind（推送方式）

```json
{
  "kind": "dingtalk",
  "label": "钉钉机器人",
  "fields": [
    { "key": "webhook", "label": "Webhook 地址", "required": true, "secret": true,
      "placeholder": "https://oapi.dingtalk.com/robot/send?access_token=...",
      "hint": "钉钉群 → 群设置 → 机器人 → 自定义机器人，复制 Webhook 地址" },
    { "key": "secret", "label": "加签密钥", "required": false, "secret": true,
      "placeholder": "SEC...", "hint": "机器人安全设置中的「加签」密钥；使用关键词或 IP 白名单时可留空" }
  ]
}
```

前端按 `fields` 动态渲染新增/编辑表单，因此新增推送方式只需后端登记（见 docs/push.md）。
`secret=true` 的字段在读取接口中脱敏（`****` + 末 4 位，未设置为空串）。
目前仅有 `dingtalk`（钉钉群机器人）。

### PushChannel（推送渠道）

```json
{
  "id": "push_7f3a9c21",
  "kind": "dingtalk",
  "kind_label": "钉钉机器人",
  "name": "运维群",
  "enabled": true,
  "events": ["failed", "needs_relogin"],
  "config": { "webhook": "****9f2a", "secret": "****cdef" }
}
```

- `events`：订阅的运行结果，取值 `success` | `partial` | `failed` | `needs_relogin`（非空、不重复）。
  每次签到运行结束后（自动重试的中间网络失败除外），向所有「已启用」且订阅了该结果的渠道发送一条消息。
- `config`：按 `PushKind.fields` 声明的键值；钉钉为 `webhook`（必填，须以
  `https://oapi.dingtalk.com/robot/send?` 开头且含 `access_token`）与 `secret`（可选，加签密钥）。

### PushChannelInput（新增/修改推送渠道）

```json
{ "kind": "dingtalk", "name": "运维群", "enabled": true, "events": ["failed"], "config": { "webhook": "https://oapi.dingtalk.com/robot/send?access_token=..." }, "clear_fields": ["secret"] }
```

- `kind`：仅创建时必填；修改时传入不同的值返回 400。
- `name`：必填，≤64 字符。`enabled`：可省略（保持不变；创建时默认 `true`）。
- `events`：必填（见上）。
- `config`：给出的键覆盖原值；**省略、空串或以 `****` 开头的值表示保持不变**（前端把脱敏占位原样回传也不会覆盖真实值）。
  创建时同样忽略 `****` 值，因此必填字段必须提供真实值。
- `clear_fields`：修改时把列出的字段置空（如清除加签密钥）；优先于同次请求的 `config`。
- 返回 `PushChannel`。

## 接口

| 方法 | 路径 | 请求 | 响应 `data` |
|---|---|---|---|
| GET | `/api/auth/state` | — | `AuthState`（无需登录） |
| POST | `/api/auth/setup` | `{"username","password","deny_public"?}` | `AuthState`，并 `Set-Cookie` |
| POST | `/api/auth/login` | `{"username","password"}` | `AuthState`，并 `Set-Cookie` |
| POST | `/api/auth/logout` | — | `{"logged_out": true}`，并清除 Cookie |
| GET | `/api/kinds` | — | `Kind[]`（`{kind, label}`） |
| GET | `/api/status` | — | `Status` |
| GET | `/api/accounts` | — | `Account[]` |
| POST | `/api/accounts` | `AccountInput` | `Account` |
| PUT | `/api/accounts/{id}` | `AccountInput` | `Account` |
| DELETE | `/api/accounts/{id}` | — | `{"deleted": true}` |
| POST | `/api/accounts/{id}/test` | — | `TestResult` |
| POST | `/api/accounts/{id}/run` | — | `{"queued": true}` |
| GET | `/api/rules` | — | `{"default": Rule}` |
| PUT | `/api/rules` | `{"default": Rule}` | `{"default": Rule}` |
| GET | `/api/rules/preview?count=5` | — | `{"runs": [unix秒,...]}` |
| GET | `/api/runs?account={id}&limit=50` | — | `Run[]`（新的在前） |
| GET | `/api/runs/{id}` | — | `Run` |
| GET | `/api/settings` | — | `Settings` |
| PUT | `/api/settings` | `Settings`（可写字段） | `Settings` |
| GET | `/api/push` | — | `{"kinds": PushKind[], "channels": PushChannel[]}` |
| POST | `/api/push` | `PushChannelInput` | `PushChannel` |
| PUT | `/api/push/{id}` | `PushChannelInput` | `PushChannel` |
| DELETE | `/api/push/{id}` | — | `{"deleted": true}` |
| POST | `/api/push/{id}/test` | — | `PushTestResult` |
| GET | `/api/export?redact=1` | — | 完整配置 JSON（`redact=1` 时凭据脱敏） |
| POST | `/api/import` | 配置 JSON | `{"imported": true}` |

除 `/api/auth/*` 外，上表所有接口都需要有效会话；未初始化返回 `401 setup_required`，
未登录返回 `401 unauthorized`。`/api/auth/state` 在「禁止公网访问」生效且客户端为公网时返回
`403 forbidden_public`。

### Status

```json
{
  "server_time": 1767501000,
  "uptime_sec": 86400,
  "config_version": 3,
  "next_run_at": 1767587400,
  "accounts": [
    { "id": "acc_7f3a9c21", "name": "主账号", "enabled": true, "needs_relogin": false,
      "today": { "...同 Account.today..." }, "next_run_at": 1767587400 }
  ]
}
```

### TestResult（测试连接：只调用 show_view_v2，不签到）

```json
{ "ok": true, "logged_in": true, "user_id": "10000001", "message": "登录态有效", "card": { "checkin_days": 11, "continue_reward": true } }
```

- `ok=false` 表示网络/代理错误；`logged_in=false` 表示 Cookie 失效（此时账号 `needs_relogin` 置为 true）。

### PushTestResult（测试推送：立即发送一条测试消息）

```json
{ "ok": true, "message": "测试消息已发送，请到群内查看" }
```

- 发送失败不是 API 错误：HTTP 200、`ok=false`，`message` 为可直接展示的原因（网络/代理错误、钉钉返回的 errcode 等）。

### 错误码

| code | 场景 |
|---|---|
| `bad_request` | JSON 不合法、字段校验失败、规则非法 |
| `setup_required` | 尚未设置管理员用户名和密码（首次初始化） |
| `unauthorized` | 未登录或会话已过期 |
| `forbidden_public` | 已开启「禁止公网访问」且客户端来自公网 |
| `invalid_credentials` | 登录用户名或密码错误 |
| `too_many_attempts` | 登录失败次数过多，暂时锁定 |
| `not_found` | 账号/运行记录/推送渠道不存在 |
| `conflict` | 账号正在运行中，拒绝再次触发；或管理员账号已初始化却再次调用 setup |
| `internal` | 其他错误 |

## 轮询建议

总览页每 5 秒轮询 `/api/status`；运行中的账号可轮询 `/api/runs/{id}` 直到 `state != "running"`。

## 澄清（实现与前端共同遵守）

1. **信封**：成功只有 `ok` 与 `data`；失败只有 `ok` 与 `error`，两者不同时出现。
2. **缺省字段**：未产生的字段**省略**而不是 `null`（如 `today` 在 `state=none` 时只有 `state`；`TestResult` 网络错误时无 `user_id`/`card`）。前端按"缺省 = null"处理。
3. **运行中的记录**：`state = "running"`，`steps` 只包含已完成的步骤（进行中的步骤不出现）；`GET /api/runs` 的列表项**包含** `steps`。
4. **分页**：`GET /api/runs` 的 `limit` 默认 50、上限 500，新的在前，只能"增大 limit"加载更多；`/api/rules/preview` 的 `count` 默认 5、上限 20。
5. **AccountInput**：`name`、`enabled` 可省略（保持不变）；`cookie`/`sk` 空串或省略表示保持不变；`clear_sk: true` 优先于同次请求里的 `sk`。
6. **更新 Cookie 后** `needs_relogin` 立即清除；`POST .../test` 与运行结果会再次判定并写回。
7. **运行中的账号**：`POST .../run` 与 `DELETE` 均返回 409。删除账号后其历史 `Run` 保留（含 `account_name` 快照）。
8. **导出/导入**：结构即 `config.json`（`version`、`accounts[]`、`rules.default`、`settings`、`push.channels[]`）。导入整体替换配置；导入文件中形如 `****xxxx` 的脱敏 `cookie`/`sk` **不会覆盖**同 id 账号已有的真实值。`settings` 中包含 `auth_username`、`auth_password_hash`、`deny_public`；`redact=1` 时 `auth_password_hash` 为空串。导入时若 `auth_password_hash` 缺失或为空串，保留当前密码哈希；旧配置缺少认证字段时也保留当前认证设置。导入新凭据会清空全部登录会话。配置文件当前版本为 3（旧版本文件读入时自动升级）。
9. **Settings**：`log_keep` 10..100000；`app_version`、`app_version_rev`、`proxy_host`（或 `egress_base`）非空；`username` 非空；`has_password`、`client_lan`、`listen`、`server_time`、`config_version`、`version` 只读。
10. **规则**：`weekly` 且 `weekdays` 全为 false 为非法；`daily` 忽略 `weekdays`。`Account.today.date` 与 `next_run_at` 均按**该账号生效的规则时区**计算。
11. **其他状态码**：未知路径或方法 → 404；请求体 > 1 MiB → 413；不支持 `Transfer-Encoding` → 501。
12. **`Status.next_run_at`**：没有启用的账号时为 `null`（省略）。
13. **推送渠道的导出/导入**：`redact=1` 时 `push.channels[].config` 的全部值替换为 `****` + 末 4 位；导入时按渠道 `id` 与字段名取回当前实例的真实值。导入文件没有 `push` 节（旧版导出）时保留当前推送渠道。若导入文件中的脱敏值在当前实例找不到对应渠道（或该字段原值为空），整个导入返回 400，提示改用未脱敏的导出文件。推送失败（网络错误、钉钉返回非 0 errcode）只写入进程日志，不影响签到记录与运行结果。
