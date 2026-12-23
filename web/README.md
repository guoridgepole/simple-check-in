# simple-check-in 管理界面

原生 TypeScript（strict）+ CSS，无前端框架；esbuild 打包为单个 `app.js`。附带纯 Node 的 mock 服务器，可脱离后端开发。

## 目录

- `src/`：页面入口、路由、API 封装、通用组件与各页面
- `mock/server.mjs`：按 `docs/api.md` 实现的开发用 mock
- `scripts/`：构建与开发脚本

## 运行

```sh
cd web
pnpm install
pnpm build              # → dist/index.html、dist/app.js、dist/style.css
pnpm exec tsc --noEmit  # 类型检查
pnpm dev                # esbuild watch + mock 服务器，访问 http://127.0.0.1:8090/
```

- `pnpm dev` / `pnpm mock` 默认监听 `127.0.0.1:8090`，可用环境变量 `PORT`、`HOST` 覆盖。
- mock 数据（含管理员账号、会话）保存在内存中，重启即重置；首次打开页面需要先完成管理员账号初始化。
- 部署时将 `dist/` 下的文件放入 nginx 静态目录；页面与 `/api` 同源。
