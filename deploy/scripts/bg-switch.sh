#!/bin/sh
# =============================================================================
# 蓝绿切换：重写 upstream 的 ACTIVE/BACKUP 端口，并让 nginx 平滑重载。
# nginx reload 是 graceful 的——在途请求/长连接（白板 WebSocket）不会被掐断，
# 这是"发布过程中页面始终可访问"的核心。
#
# 用法: bg-switch.sh <active_port> <backup_port>
#   例: bg-switch.sh 3003 3002   # 流量切到 canary
#       bg-switch.sh 3002 3003   # 收尾切回常驻容器
# 回滚: 跑一次 bg-switch.sh 3002 3003 即可（旧容器还在时秒级恢复）
# =============================================================================
set -eu

ACTIVE=${1:?用法: bg-switch.sh <active_port> <backup_port>}
BACKUP=${2:?用法: bg-switch.sh <active_port> <backup_port>}
CONF=/etc/nginx/conf.d/classanimal-upstream.conf

# 前置守卫（12-04 实测坑）：主 nginx.conf 逐文件 include，缺这行 upstream 不生效，
# 且 server 块引用它会让 nginx 重启直接失败。缺就补，补不了就拒绝切换。
if ! grep -q 'classanimal-upstream.conf' /etc/nginx/nginx.conf; then
  cp /etc/nginx/nginx.conf "/etc/nginx/nginx.conf.bak-bg-$(date +%H%M%S)"
  sed -i 's|^\(\s*\)include /etc/nginx/conf.d/pet-443.conf;|\1include /etc/nginx/conf.d/classanimal-upstream.conf;  # ClassAnimal 蓝绿 upstream\n\1include /etc/nginx/conf.d/pet-443.conf;|' /etc/nginx/nginx.conf
  if ! grep -q 'classanimal-upstream.conf' /etc/nginx/nginx.conf; then
    echo "!! nginx.conf 里补不上 classanimal-upstream include —— 拒绝切换（未动线上）"
    exit 1
  fi
  echo "  nginx.conf 已补 upstream include"
fi

# 先备份现有生效配置（只留最近一份，便于人工比对）
[ -f "$CONF" ] && cp "$CONF" /tmp/classanimal-upstream.prev 2>/dev/null || true

cat > "$CONF" <<EOF
# 由 deploy/scripts/bg-switch.sh 生成（${ACTIVE} 生效 / ${BACKUP} 备用）；手改请改本文件后 nginx -t && reload
upstream classanimal_app {
    server 127.0.0.1:${ACTIVE} max_fails=2 fail_timeout=5s;   # ACTIVE
    server 127.0.0.1:${BACKUP} backup;                        # BACKUP(canary)
    keepalive 16;
}
EOF

if ! nginx -t >/tmp/nginx-t-bg.log 2>&1; then
  echo "!! nginx -t 没过，未重载（配置见 /tmp/nginx-t-bg.log）"
  [ -f /tmp/classanimal-upstream.prev ] && cp /tmp/classanimal-upstream.prev "$CONF"
  exit 1
fi

if ! /etc/init.d/nginx reload >/dev/null 2>&1; then
  echo "!! nginx reload 失败"
  exit 1
fi

echo "nginx 上游 → 生效 ${ACTIVE} / 备用 ${BACKUP}"
