#!/bin/bash
# Rattle 快速迭代（不证明，仅用于改代码时查错；发布只认 Bazel 验证构建）。
#
#   tools/dev.sh            # 编译 src/ 为 build/simple_check_in（--unproved --incremental）
#   tools/dev.sh --watch    # 监视文件变化自动重编
#   tools/dev.sh --test     # 运行 crate 内测试（走 Bazel 验证构建 + rattle_test）
#
# 前置：../rattle/rattle/build/rattle 已按 README 的“工具链（一次性）”构建；
#       标准库 .rti 缺失时本脚本会自动生成一次。

set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
RATTLE_DIR=${RATTLE_DIR:-$ROOT/../rattle/rattle}
RATTLE=$RATTLE_DIR/build/rattle
CRATE=simple_check_in

if [ ! -x "$RATTLE" ]; then
  echo "未找到 Rattle 编译器：$RATTLE（构建方法见 README 的“工具链（一次性）”一节）" >&2
  exit 1
fi

LIBS="core os access heap global alloc std"
NEED_RTI=0
for c in $LIBS; do
  [ -f "$RATTLE_DIR/bazel-bin/library/$c/$c.rti" ] || NEED_RTI=1
done
if [ "$NEED_RTI" = 1 ]; then
  echo "[dev] 生成标准库接口（一次性）..."
  (cd "$RATTLE_DIR" && bazel build --output_groups=code //library/{core,os,access,heap,global,alloc,std})
fi

ARGS=$(for c in $LIBS; do echo "$c=$RATTLE_DIR/bazel-bin/library/$c/$c.rti"; done)
mkdir -p build

MODE=${1:-}
case "$MODE" in
  --watch)
    exec "$RATTLE" build --unproved --incremental --watch --crate-name "$CRATE" --output "build/$CRATE" \
      --library-crates core,os,access,heap,global,alloc,std $ARGS "$CRATE=src/main.rt,core,std"
    ;;
  --test)
    exec bazel test //:simple_check_in_test
    ;;
  *)
    "$RATTLE" build --unproved --incremental --crate-name "$CRATE" --output "build/$CRATE" \
      --library-crates core,os,access,heap,global,alloc,std $ARGS "$CRATE=src/main.rt,core,std"
    echo "[dev] 产物：build/$CRATE（未证明，不可发布）"
    ;;
esac
