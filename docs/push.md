# 推送配置

管理界面「推送」页（导航栏「规则」与「记录」之间）用于配置签到结果的推送渠道。每次签到运行结束后
（自动重试的中间网络失败除外；重试达到上限后推送最终结果），会向所有「已启用」且订阅了该结果事件的
渠道发送一条消息；推送在后台线程进行，失败只写入进程日志（`[push] ...`），不影响签到记录。
通过 `--once` 手动执行的运行同样会推送（同步发送，保证进程退出前完成）。

## 当前支持：钉钉群机器人

1. 钉钉群 → 群设置 → 机器人 → 添加机器人 → 自定义机器人。
2. 安全设置选择「加签」（推荐）或「自定义关键词」（例如关键词设为 `简单签到`）。
3. 复制 **Webhook 地址**（形如 `https://oapi.dingtalk.com/robot/send?access_token=...`）和加签 **密钥**（`SEC...`）。
4. 在「推送 → 新增推送」中填写名称、Webhook、加签密钥，选择要推送的事件，保存后可点「测试」发送测试消息。

- Webhook 必须属于 `https://oapi.dingtalk.com/robot/send`；后端经 nginx 的 `/egress/dingtalk/` 出网代理访问，
  不会把 Webhook 中的 `access_token` 暴露给前端（读取接口只显示 `****` + 末 4 位）。
- 加签按钉钉文档计算：`HMAC-SHA256(secret, timestamp + "\n" + secret)`，Base64 后 URL 编码并附加
  `timestamp` 与 `sign` 参数。
- 消息为文本类型，包含账号、结果、类型、触发方式、时间、摘要与运行记录 ID。

## 事件

| 事件 | 说明 |
|---|---|
| `success` | 签到成功 |
| `partial` | 签到成功但后续步骤失败 |
| `failed` | 签到失败（含达到最大重试次数） |
| `needs_relogin` | 登录态失效，需要更新 Cookie |

## 扩展新的推送方式

后端 `src/push.rt` 是渠道注册表，前端根据 `GET /api/push` 返回的字段声明动态渲染表单，因此新增渠道
只需要改后端：

1. 新建 `src/push/<kind>.rt`，实现三个函数：
   - `fields() -> Vec<FieldSpec>`：字段声明（键、标签、是否必填、是否凭据、占位与提示）；
   - `validate(&PushChannel) -> Result<(), String>`：按字段校验渠道配置，错误文案直接展示给用户；
   - `send(&PushChannel, proxy_host, now_unix, content) -> Result<(), String>`：发送一条文本消息。
   出网仍由 nginx 承担 TLS：向本地代理的 `/egress/<kind>/` 发明文 HTTP，并在
   `deploy/nginx/conf.d/checkin.conf` 增加对应的 `location /egress/<kind>/`（只允许 127.0.0.1）。
   在 `src/push.rt` 顶部加 `pub mod <kind>;`。
2. 在 `src/push.rt` 的 `KINDS` 登记 `kind` 与中文标签，并在 `fields()`、`validate_channel()`、`send()`
   三个分发点增加分支。
3. 在 `src/tests.rt` 增加校验/签名测试，更新 `docs/api.md` 的字段说明。

`FieldSpec.secret = true` 的字段读取时脱敏；新增凭据字段无需改前端或脱敏逻辑。
渠道的其他行为（启用开关、事件订阅、测试按钮、删除）均由注册表统一处理。

## 配置与备份

`PushChannel` 保存在 `config.json` 的 `push.channels[]`（`id`、`kind`、`name`、`enabled`、`events`、
`config` 键值对象），权限与整个文件一致（0600）。读取接口按字段声明脱敏，脱敏导出（`redact=1`）
会隐藏全部渠道配置值；导入脱敏导出文件时按渠道 `id` 与字段名保留当前实例已有的真实值，导入文件
没有 `push` 节时保留当前渠道。

`config.json` 版本号为 3；旧版本文件读入时自动升级。
