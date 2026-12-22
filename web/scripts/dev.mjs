// 开发脚本：同时启动 esbuild watch 与 mock 服务器（`pnpm dev`）。
// - TypeScript 变更 → esbuild 重新打包 dist/app.js（带 inline sourcemap）
// - index.html / style.css 变更 → 直接复制到 dist/
// - mock 服务器静态托管 dist/，浏览器访问 http://127.0.0.1:8090/ （刷新即可看到更新）
// 环境变量：PORT（默认 8090）、HOST（默认 127.0.0.1）
import { watch } from 'node:fs';
import { buildWatch } from './build.mjs';
import { SRC, STATIC_FILES, copyStatic } from './common.mjs';
import { startMock } from '../mock/server.mjs';

const PORT = Number(process.env.PORT || 8090);
const HOST = process.env.HOST || '127.0.0.1';

const ctx = await buildWatch();

let copyTimer = null;
const staticWatcher = watch(SRC, { recursive: true }, (_event, filename) => {
  if (!filename || !STATIC_FILES.includes(String(filename))) return;
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    copyStatic()
      .then(() => console.log(`[web] 已更新 dist/${filename}`))
      .catch((e) => console.error('[web] 复制静态文件失败：', e instanceof Error ? e.message : e));
  }, 50);
});
staticWatcher.on('error', () => {});

const server = startMock({ port: PORT, host: HOST, log: true });
server.on('error', (e) => {
  console.error(`[web] mock 服务器启动失败：${e.code === 'EADDRINUSE' ? `端口 ${PORT} 已被占用` : e.message}`);
  process.exit(1);
});
server.on('listening', () => {
  console.log(`[web] dev 已启动：http://${HOST}:${PORT}/   （Ctrl+C 退出）`);
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  staticWatcher.close();
  await ctx.dispose().catch(() => {});
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
