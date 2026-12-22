# simple-check-in（简单签到）

按**签到类型**管理多个账号的自动签到应用。V1 支持「什么值得买」App 端接口，提供网页管理界面，用于维护账号 Cookie、签到时间规则与运行记录。新增签到类型时在 `src/sites.rt` 登记并实现对应流程。

服务端使用 [Rattle](https://github.com/anthropics/rattle) 编写（`src/*.rt`），契约与证明位于 `specs/`、`proofs/`；发布必须通过 Bazel 验证构建。TLS 与出网由 nginx 承担。

- 管理 API 契约：[docs/api.md](docs/api.md)
- 什么值得买 App 端协议笔记：[docs/smzdm-protocol.md](docs/smzdm-protocol.md)

## 前置条件

- x86-64 Linux，AVX2；构建 Rattle 工具链建议 32 GiB 内存
- gcc、rustup、Bazelisk（`bazel` 在 PATH 中）、Bash ≥ 4.4

## 工具链（一次性）

```sh
git clone --depth 1 https://github.com/anthropics/rattle.git ../rattle
(cd ../rattle/antt && rustup target add x86_64-unknown-linux-musl)
(cd ../rattle/rattle && ./bootstrap.sh)   # 耗时数小时，产出 ../rattle/rattle/build/rattle
```

## 构建

```sh
bazel build //:simple_check_in        # 验证构建（证明 + O3），产物 bazel-bin/simple_check_in
bazel test //:simple_check_in_test    # crate 内单元测试（rattle_test）
```

## 开发

日常迭代只编译不证明（不可发布）；提交前必须跑完整的 Bazel 验证构建与测试：

```sh
tools/dev.sh            # rattle build --unproved --incremental，产物 build/simple_check_in
tools/dev.sh --test     # 运行 crate 内测试（Bazel 验证构建 + rattle_test）
```

修改 `src/*.rt` 中的循环时，可能需要同步更新 `proofs/Invariants.antt`，否则验证构建会报告未证明的循环目标。

前端：`cd web && pnpm install && pnpm build`（产物 `web/dist/`，由 nginx 托管）；`pnpm dev` 启动带 mock 的开发服务器。
详见 [web/README.md](web/README.md)。

## 部署（Docker，单容器）

镜像由 `deploy/docker/Dockerfile` 构建，包含 nginx、签到进程与网页静态文件。

```sh
deploy/build.sh --web                          # Bazel 验证构建 + 前端
cd deploy && docker compose up -d --build      # 启动（数据在 ./data）
```

浏览器打开 `http://<服务器>:8080/`，在「账号」页添加从什么值得买 App 抓包的 Cookie，点「测试连接」确认登录态。
管理界面无内置认证，默认只绑定宿主机 `127.0.0.1`；远程访问请用 SSH 隧道（`ssh -L 8080:127.0.0.1:8080 服务器`）
或置于已有 HTTPS 反向代理之后。确需直接暴露时，可改用 `-p 8080:8080` 并启用
`deploy/nginx/conf.d/checkin.conf` 中的 Basic Auth。
若使用绑定目录而非命名卷，需要让容器内的 `app` 用户（uid 100）可写数据目录：`sudo chown 100 ./data`。

## 运维

- **数据**：数据目录内的 `config.json`（账号 Cookie、规则、设置，权限 600）与 `runs.jsonl`（运行记录，最近 N 条）。
  备份该目录即可（compose 默认 `deploy/data/`）；**其中含登录凭据，请勿公开**。
- **Cookie 更新**：账号标记「需重新登录」后，在「账号 → 编辑」粘贴新 Cookie 保存，再点「测试连接」确认。
- **日志**：`docker logs -f simple-check-in`（不含凭据）。
- **手动执行一次**：页面「立即签到」，或 `docker exec simple-check-in /usr/local/bin/simple-check-in --once <账号id> --data-dir /data`。
- **升级**：`git pull && deploy/build.sh --web && cd deploy && docker compose up -d --build`。
