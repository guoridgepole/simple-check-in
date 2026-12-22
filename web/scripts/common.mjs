// 构建脚本共用部分：路径、esbuild 选项、静态文件拷贝。
import { chmod, copyFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SRC = path.join(ROOT, 'src');
export const DIST = path.join(ROOT, 'dist');

/** 不经 esbuild、原样复制到 dist 的文件（index.html 内用相对路径引用 app.js / style.css）。 */
export const STATIC_FILES = ['index.html', 'style.css'];

/** esbuild 配置：src/app.ts → dist/app.js（IIFE，ES2020，UTF-8 不转义中文）。 */
export function esbuildOptions(extra = {}) {
  return {
    entryPoints: [path.join(SRC, 'app.ts')],
    bundle: true,
    outfile: path.join(DIST, 'app.js'),
    format: 'iife',
    target: ['es2020'],
    charset: 'utf8',
    legalComments: 'none',
    logLevel: 'silent',
    ...extra,
  };
}

export async function copyStatic() {
  await mkdir(DIST, { recursive: true });
  for (const f of STATIC_FILES) {
    const target = path.join(DIST, f);
    await copyFile(path.join(SRC, f), target);
    // nginx 以非 root 用户读取静态文件；统一为 644，避免沿用源文件的 600。
    await chmod(target, 0o644);
  }
}

export async function fileSize(file) {
  try {
    return (await stat(file)).size;
  } catch {
    return 0;
  }
}

export function fmtSize(bytes) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} kB`;
}
