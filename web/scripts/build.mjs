// 构建脚本。
//   node scripts/build.mjs    一次性构建（minify）到 dist/（`pnpm build`）
//   buildWatch()             供 scripts/dev.mjs 使用的 watch 模式
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { DIST, STATIC_FILES, copyStatic, esbuildOptions, fileSize, fmtSize } from './common.mjs';

async function report(result) {
  if (result.errors.length > 0) {
    const msgs = await esbuild.formatMessages(result.errors, { kind: 'error', color: true });
    console.error(msgs.join(''));
    return;
  }
  for (const w of await esbuild.formatMessages(result.warnings, { kind: 'warning', color: true })) {
    console.warn(w);
  }
  const files = ['app.js', ...STATIC_FILES];
  const sizes = await Promise.all(files.map(async (f) => `${f} ${fmtSize(await fileSize(path.join(DIST, f)))}`));
  console.log(`[web] 构建完成 → dist/（${sizes.join('，')}）`);
}

export async function buildOnce() {
  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });
  const result = await esbuild.build(esbuildOptions({ minify: true }));
  await copyStatic();
  await report(result);
}

export async function buildWatch() {
  await copyStatic();
  const ctx = await esbuild.context(
    esbuildOptions({
      minify: false,
      sourcemap: 'inline',
      plugins: [
        {
          name: 'copy-static',
          setup(build) {
            build.onEnd(async (result) => {
              await copyStatic();
              await report(result);
            });
          },
        },
      ],
    }),
  );
  await ctx.watch();
  return ctx;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  buildOnce().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
