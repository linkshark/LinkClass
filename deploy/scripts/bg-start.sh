#!/bin/sh
# =============================================================================
# 蓝绿起手：在新镜像构建完成后，先在备用端口 3003 起 canary，
# 健康+前端双检查通过后，才把 nginx 流量切过去。
# 期间旧容器仍在 3002 正常服务 —— 用户全程无感；canary 起不来就原地退出，
# 旧版本一行没动，等于什么都没发生。
#
# 前置：deploy/.env 里必须有 TEACHER_PASSWORD（compose 与 canary 共用同一份）
# 用法: bg-start.sh   （在 $DIR 下执行；DIR 默认 /mnt/docker/classanimal）
# =============================================================================
set -eu

DIR=${DIR:-/mnt/docker/classanimal}
cd "$DIR"

ACTIVE=3002
STANDBY=3003

PW=$(sed -n 's/^TEACHER_PASSWORD=//p' deploy/.env 2>/dev/null | head -1)
if [ -z "$PW" ]; then
  echo "!! deploy/.env 里没有 TEACHER_PASSWORD —— 拒绝启动 canary（也不许退回弱默认密码）"
  exit 1
fi

# 清掉上一轮可能残留的 canary（同端口会冲突）
docker rm -f classanimal-canary >/dev/null 2>&1 || true

echo "== 起 canary（新镜像，127.0.0.1:$STANDBY，独立端口不抢占线上流量）=="
docker run -d --name classanimal-canary --restart unless-stopped \
  -p 127.0.0.1:"$STANDBY":3002 \
  -e TZ=Asia/Shanghai \
  -e PORT=3002 \
  -e DB_PATH=/data/pet-garden.db \
  -e TEACHER_PASSWORD="$PW" \
  -v "$DIR/data:/data" \
  classanimal:latest >/dev/null

ok=0
i=0
while [ "$i" -lt 40 ]; do
  i=$((i+1))
  sleep 2
  if curl -s -m 3 "http://127.0.0.1:$STANDBY/api/health" | grep -q ok; then
    ok=1
    echo "CANARY_HEALTH_OK after ~$((i*2))s"
    break
  fi
done
if [ "$ok" != "1" ]; then
  echo "!! canary 健康检查超时（旧版本仍在服务，本次发布未生效）"
  docker logs --tail 30 classanimal-canary 2>&1 | tail -20
  docker rm -f classanimal-canary >/dev/null 2>&1 || true
  exit 1
fi

# 光 API 通不够：静态前端也可能是兜底页，必须验到真内容
if ! curl -sf -m 5 "http://127.0.0.1:$STANDBY/pet-garden/" | grep -q 'id="app"' && curl -sf -m 5 "http://127.0.0.1:$STANDBY/pet-garden/" | grep -q '/pet-garden/assets/'; then
  echo "!! canary 前端取不到应用页（旧版本仍在服务）"
  docker logs --tail 20 classanimal-canary 2>&1 | tail -10
  docker rm -f classanimal-canary >/dev/null 2>&1 || true
  exit 1
fi

echo "== 切换流量到 canary =="
sh deploy/scripts/bg-switch.sh "$STANDBY" "$ACTIVE"
echo "CANARY_IN_SERVICE (旧容器 3002 仍在运行，待验收通过后收尾)"
