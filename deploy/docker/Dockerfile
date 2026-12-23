# simple-check-in 单容器镜像：nginx（TLS 出网代理 + 管理界面）+ Rattle 签到进程。
#
# 构建前先在项目根目录执行 deploy/build.sh --web（产出 deploy/build/simple_check_in 与 web/dist），
# 再构建镜像：docker build -f deploy/docker/Dockerfile -t simple-check-in:latest .
# 运行方式见 README。
#
# 镜像内：nginx 监听 8080（/api/ 反代到 127.0.0.1:8090）；签到进程以非 root 用户 app 运行，
# 数据目录 /data（config.json 含 Cookie，权限 600）。

FROM nginx:stable-alpine-slim

LABEL org.opencontainers.image.title="simple-check-in" \
      org.opencontainers.image.description="简单签到：什么值得买自动签到，带网页管理界面"

# 签到进程的运行用户；su-exec 用于从 root 的入口脚本降权启动它。
RUN addgroup -S app && adduser -S -G app -h /data -s /sbin/nologin app \
    && apk add --no-cache su-exec \
    && mkdir -p /data && chown app:app /data

COPY deploy/build/simple_check_in /usr/local/bin/simple-check-in
COPY deploy/nginx/conf.d/checkin.conf /etc/nginx/conf.d/default.conf
COPY web/dist /srv/simple-check-in/web
COPY deploy/docker/entrypoint.sh /entrypoint.sh
RUN chmod 755 /entrypoint.sh /usr/local/bin/simple-check-in

EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/api/auth/state || exit 1

ENTRYPOINT ["/entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]
