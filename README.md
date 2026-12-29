# simple-check-in（简单签到）

## 一、界面概览

部署完成后，通过浏览器访问管理界面即可完成全部日常操作。下面按首次使用的顺序介绍主要页面。

### 1. 初始化

首次打开会进入「初始化管理员账号」页面：设置管理员的用户名和密码，并按需保留默认勾选的「禁止公网访问」。保存后自动登录，该页面不会再次出现。

![初始化管理员账号](docs/images/init.png)

### 2. 登录

之后每次打开页面都需要输入管理员用户名和密码登录，会话 7 天有效（服务重启后需重新登录）。

![登录](docs/images/login.png)

### 3. 首页（总览）

登录后进入「总览」页，可查看服务时间、运行时长、下次全局执行时间与启用账号数量，并手动刷新。左侧导航可切换总览、账号、规则、推送、记录、设置各模块。

![总览](docs/images/overview.png)

### 4. 账号

在「账号」页管理签到账号：新增或编辑账号名称、签到类型（如「什么值得买」）、Cookie、`sk`，设置是否参与定时签到，以及是否使用默认规则或单独覆盖签到时间。

![账号](docs/images/accounts.png)

### 5. 规则

在「规则」页配置默认签到时间规则：每天或按星期执行、执行时间与时区、随机抖动、最大尝试次数、重试退避、账号间隔与补跑开关；右侧会预览未来 5 次执行时间。账号未单独覆盖时均使用默认规则。

![规则](docs/images/rules.png)

## 二、说明

按**签到类型**管理多个账号的自动签到应用。V1 支持「什么值得买」App 端接口，提供网页管理界面，用于维护账号 Cookie、签到时间规则、运行记录与推送渠道（钉钉群机器人）。新增签到类型时在 `src/sites.rt` 登记并实现对应流程；新增推送方式时在 `src/push.rt` 登记（见 [docs/push.md](docs/push.md)）。

服务端使用 [Rattle](https://github.com/anthropics/rattle) 编写（`src/*.rt`），契约与证明位于 `specs/`、`proofs/`；发布必须通过 Bazel 验证构建。TLS 与出网由 nginx 承担。

- 管理 API 契约：[docs/api.md](docs/api.md)
- 推送渠道配置与扩展：[docs/push.md](docs/push.md)
- 什么值得买 App 端协议笔记：[docs/smzdm-protocol.md](docs/smzdm-protocol.md)

## 三、前置条件

- x86-64 Linux，AVX2；构建 Rattle 工具链建议 32 GiB 内存
- gcc、rustup、Bazelisk（`bazel` 在 PATH 中）、Bash ≥ 4.4

## 四、部署方式一：直接部署

### 1. 拉取镜像

```
docker pull guoridgepole/simple-check-in:v0.1.0
```

### 2. 启动容器

```
docker run -d --name simple-check-in \
--restart unless-stopped \
-p 8080:8080 \
-v /opt/docker-volume/simple-check-in/data:/data \
guoridgepole/simple-check-in:v0.1.0
```

## 五、部署方式二：自行编译部署

### 1. 工具链（搭建Rattle环境）

```sh
git clone --depth 1 https://github.com/anthropics/rattle.git ../rattle
(cd ../rattle/antt && rustup target add x86_64-unknown-linux-musl)
(cd ../rattle/rattle && ./bootstrap.sh)   # 耗时数小时，产出 ../rattle/rattle/build/rattle
```

### 2. 编译

```sh
bazel build //:simple_check_in        # 验证构建（证明 + O3），产物 bazel-bin/simple_check_in
bazel test //:simple_check_in_test    # crate 内单元测试（rattle_test）
```

### 3. 开发

日常迭代只编译不证明（不可发布）；提交前必须跑完整的 Bazel 验证构建与测试：

```sh
tools/dev.sh            # rattle build --unproved --incremental，产物 build/simple_check_in
tools/dev.sh --test     # 运行 crate 内测试（Bazel 验证构建 + rattle_test）
```

修改 `src/*.rt` 中的循环时，可能需要同步更新 `proofs/Invariants.antt`，否则验证构建会报告未证明的循环目标。

前端：`cd web && pnpm install && pnpm build`（产物 `web/dist/`，由 nginx 托管）；`pnpm dev` 启动带 mock 的开发服务器。  
详见 [web/README.md](web/README.md)。

### 4. 部署（Docker，单容器）

镜像由 `deploy/docker/Dockerfile` 构建，包含 nginx、签到进程与网页静态文件。

```sh
deploy/build.sh --web                          # Bazel 验证构建 + 前端
cd deploy && docker compose up -d --build      # 启动（数据在 ./data）
```

浏览器打开 `http://<服务器>:8080/`。**首次打开必须先在「初始化管理员账号」页面设置登录用户名和密码**，  
「禁止公网访问」默认勾选；保存后自动登录。之后每次打开页面都需要先输入该账号和密码。

- **登录**：单管理员账号；用户名/密码只以 PBKDF2-HMAC-SHA256 哈希保存在 `config.json`，会话 Cookie 为  
  `HttpOnly; SameSite=Lax`、7 天有效（进程重启后需重新登录）。
- **禁止公网访问**：默认开启，在初始化完成后生效。开启时只有局域网/本机访问被放行，公网请求返回 403，  
  静态页面也会被 nginx 的 `auth_request` 直接拦截。如需公网访问，先在局域网登录，到「设置」中取消勾选并保存。
- 应用按 TCP 对端地址和 nginx 覆盖写入的 `X-Real-IP` 判断来源；如改用其他反向代理，请确保覆盖设置  
  `X-Real-IP`，否则「禁止公网访问」会按代理地址判断。
- 若通过公网完成首次初始化且保持「禁止公网访问」勾选，保存后公网请求会被立即拒绝；请改从局域网或  
  SSH 隧道访问（`ssh -L 8080:127.0.0.1:8080 服务器`）。
- 对外暴露时建议置于 HTTPS 反向代理之后（登录密码与 Cookie 需要 HTTPS 保护）。  
  若使用绑定目录而非命名卷，需要让容器内的 `app` 用户（uid 100）可写数据目录：`sudo chown 100 ./data`。

## 运维

- **数据**：数据目录内的 `config.json`（账号 Cookie、规则、设置，权限 600）与 `runs.jsonl`（运行记录，最近 N 条）。  
  备份该目录即可（compose 默认 `deploy/data/`）；**其中含账号 Cookie 与登录密码哈希，请勿公开**。
- **忘记登录密码**：停止服务，编辑 `config.json`，把 `settings.auth_username` 与  
  `settings.auth_password_hash` 置为空串（或删除这两个字段），重启服务后从局域网/本机打开页面，  
  重新设置管理员账号和密码。该操作等同于回到首次初始化状态。
- **Cookie 更新**：账号标记「需重新登录」后，在「账号 → 编辑」粘贴新 Cookie 保存，再点「测试连接」确认。
- **推送**：在「推送」页新增钉钉群机器人（Webhook + 可选加签密钥），勾选要推送的结果；保存后点「测试」  
  立即发送一条测试消息。Webhook 与密钥保存后只显示末 4 位；推送结果见进程日志中的 `[push]` 行。
- **日志**：`docker logs -f simple-check-in`（不含凭据）。
- **手动执行一次**：页面「立即签到」，或 `docker exec simple-check-in /usr/local/bin/simple-check-in --once <账号id> --data-dir /data`。
- **升级**：`git pull && deploy/build.sh --web && cd deploy && docker compose up -d --build`。