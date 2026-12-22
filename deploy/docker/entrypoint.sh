#!/bin/sh
# 单容器入口：先以非 root 用户启动签到进程（后台），再由 nginx 作为 PID 1 接管容器。
#
# 以 root 启动时：确保 /data 属于 app 用户，再用 su-exec 降权运行签到进程。
# 以非 root 启动（docker run --user）时：跳过 chown，直接后台运行签到进程（/data 需对该用户可写）。

set -e

mkdir -p /data

if [ "$(id -u)" = "0" ]; then
    chown app:app /data 2>/dev/null || true
    su-exec app:app /usr/local/bin/simple-check-in serve --data-dir /data &
else
    /usr/local/bin/simple-check-in serve --data-dir /data &
fi

# nginx 作为前台主进程（容器停止时 SIGTERM 送达 nginx；签到进程随容器退出）。
exec "$@"
