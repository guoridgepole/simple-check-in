#!/bin/bash
# 构建发布产物并准备 Docker 构建上下文。
#
#   deploy/build.sh            # Bazel 验证构建（证明 + O3）→ deploy/build/simple_check_in
#   deploy/build.sh --web      # 同时构建前端 web/dist
#
# 发布只认 Bazel 验证构建；`rattle build --unproved` 的产物不作发布依据。

set -euo pipefail
cd "$(dirname "$0")/.."

mkdir -p deploy/build
bazel build //:simple_check_in
install -m 0755 bazel-bin/simple_check_in deploy/build/simple_check_in
echo "[build] Bazel 验证构建已复制到 deploy/build/simple_check_in"

if [ "${1:-}" = "--web" ] || [ "${2:-}" = "--web" ]; then
  (cd web && pnpm install --frozen-lockfile && pnpm build)
  echo "[build] 前端已构建到 web/dist"
fi
