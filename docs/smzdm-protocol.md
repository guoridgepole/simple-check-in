# 什么值得买 App 端签到协议（维护笔记）

整理自社区实现（hex-ci/smzdm_script）与接口排查，供接口变化时参考。代码位置：`src/smzdm/`。

## 总览

| 步骤 | 请求 | 说明 |
|---|---|---|
| 0 | `GET app-api.smzdm.com/get_server_time` | 只读响应 `Date` 头作为签名时间（允许约 5 分钟偏差）；取不到用本地时钟 |
| 1 | `POST user-api.smzdm.com/checkin/show_view_v2` | 渲染签到卡片；"测试连接"也用它；`data.rows[].cell_data.checkin_continue.continue_checkin_reward_show` 决定是否有连签额外奖励；连续天数在 `rows[].cell_data.checkin_num`（卡片体积较大，>16 KiB） |
| 2 | `POST user-api.smzdm.com/checkin` | 签到；成功 `data.{daily_num,cgold,pre_re_silver,cards,is_signed_today}`（**字符串**，兼容脚本推断的 `data.data`） |
| 3 | `POST user-api.smzdm.com/checkin/all_reward` | 当日奖励；`error_code = 4` 表示没有可领（正常） |
| 4 | `POST user-api.smzdm.com/checkin/extra_reward` | 仅当卡片显示有连签额外奖励时调用 |
| 5 | `POST user-api.smzdm.com/vip` | 经验/等级；信封 `smzdm_id` 或 `data.base.user_smzdm_id` 可补出用户 id |

成功判定：响应 JSON 的 `error_code == 0`（**可能是数字也可能是字符串**，用 `as_i64_lenient`）。

## 请求头

```
User-Agent: smzdm_android_V<版本> rv:<版本码> (Redmi Note 3;Android10.0;zh)smzdmapp
request_key: <8 位随机数><秒级时间戳>
Cookie: <重建后的安卓 Cookie>
Accept-Encoding: identity
Content-Type: application/x-www-form-urlencoded; charset=utf-8
```

## 表单签名 `sign`

1. 公共参数：`weixin=1`、`basic_v=0`、`f=android`、`v=<App 版本>`、`time=<秒级时间戳>000`、`zhuanzai_ab=`，与业务参数合并（`sign.rt::build_form`）。
2. **值为空的键不参与签名**（但仍随表单发送）。
3. 其余键按 ASCII 升序拼成 `k=v&k=v`，去掉空格，末尾追加 `&key=apr1$AwP!wRRT$gJ/q.X24poeBInlUJC`。
4. `sign = MD5(...)` 大写十六进制，追加到表单末尾。

## 设备签名 `sk`

- `sk = Base64(DES-ECB-PKCS7(key = "geZm53XA", 明文 = userId + deviceId))`。
  值得买 App 所用的 CryptoJS 以 16 字节 key 调用 DES，但只取前 64 位，即前 8 字节。
- `userId` = Cookie 的 `smzdm_id`；`deviceId` = 32 位 `[0-9a-zA-Z]`。
- 未提供真实 `sk` 时：`deviceId` 由 `sha256("smzdm_script_device_v1:" + userId)` 逐字节对 62 取模映射到字符集派生（跨运行固定），`device_rid` Cookie = `md5(deviceId)`。
- 从 App 抓包得到的 `sk` 可 DES 反解出设备段，用于把 Cookie 的 `device_rid` 对齐到同一设备。

## 浏览器 Cookie 也可用

浏览器 Cookie（含 `sess`、`smzdm_id`，无 `device_rid`/设备标识）可用：程序按 `smzdm_id` 派生设备串并补齐 `device_rid`，服务端正常接受。App 抓包的 Cookie 风控更宽松，仍为首选。

## Cookie 重建（`cookie.rt::rebuild_android`）

覆盖 `v`、`device_smzdm_version_code`、`device_system_version=10.0`、`apk_partner_name=smzdm_download`、`partner_name=smzdm_download`、`device_smzdm=android`、`f=android`、`basic_v=0`；缺则补 `device_type=`；删除 `smzdm_version`、`device_smzdm_version`、`device_name`；首个 `iphone`/`iPhone` 替换为 `android`/`Android`。
必需字段 `sess`、`device_rid`；设备标识二选一：`device_id|pr_device_id`、`z_dr|pr_z_dr`。推荐从 **Android App 抓包**获取。

## 节奏与风控

步骤间随机等 3–10 秒（5% 概率额外 15–45 秒），账号间随机 10–30 秒；业务失败不重试，仅网络错误按规则重试。

## 已知响应

| `error_code` | 含义 |
|---|---|
| `0` | 成功 |
| `4`（all_reward） | 今日没有可领奖励 |
| `-1` + `Sign time out of data` / `Sign param not enough` | 签名时间过期 / 签名参数不足（当前实现不再出现） |
| `11111` + `貌似网络不太稳定，稍后重试~` | 无效登录态或风控拒绝 |
| `0` + `error_msg="已签到"` + `is_signed_today="1"` | 当天重复签到：仍是成功，按"今日已签到"处理 |

其他错误码按原样记录到运行记录，可据此补充映射。
