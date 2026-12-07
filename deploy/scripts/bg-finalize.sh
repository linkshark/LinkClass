#!/bin/sh
# =============================================================================
# 蓝绿收尾：外部验收已通过后执行。
#   ① 停旧容器（此刻流量在 canary，用户无感）
#   ② 用新镜像把 compose 常驻容器起回 3002（restart 策略/日志限制这些 compose 语义回来）
#   ③ 上游切回 3002（canary 留作备用）
#   ④ 撤掉 canary
# 任何一步失败都会打印现场；此前流量仍在 canary 上，线上不会断。
#
# 用法: bg-finalize.sh
# =============================================================================
set -eu

DIR=${DIR:-/mnt/docker/classanimal}
cd "$DIR"

echo "== 1/4 停旧容器（流量已在 canary，不影响访问）=="
docker stop classanimal >/dev/null 2>&1 || true

echo "== 2/4 以新镜像重建常驻容器 =="
docker compose -f deploy/docker-compose.yml up -d

ok=0
i=0
while [ "$i" -lt 40 ]; do
  i=$((i+1))
  sleep 2
  if curl -s -m 3 http://127.0.0.1:3002/api/health | grep -q ok; then
    ok=1
    echo "MAIN_HEALTH_OK after ~$((i*2))s"
    break
  fi
done
if [ "$ok" != "1" ]; then
  echo "!! 常驻容器健康检查超时 —— 流量仍在 canary，线上未断；请查 docker logs classanimal"
  docker logs --tail 30 classanimal 2>&1 | tail -20
  exit 1
fi

echo "== 3/4 上游切回 3002 =="
sh deploy/scripts/bg-switch.sh 3002 3003

echo "== 4/4 撤掉 canary =="
docker rm -f classanimal-canary >/dev/null 2>&1 || true

# 最终一致性自检：对外生效的端口确实是 3002，容器都在位
echo "== 收尾状态 =="
docker inspect classanimal --format 'restart={{.HostConfig.RestartPolicy.Name}} status={{.State.Status}} image={{.Image}}' 2>/dev/null || true
if docker ps --format '{{.Names}}' | grep -qx classanimal-canary; then
  echo "⚠️ canary 仍在运行（未撤干净）"
else
  echo "canary 已撤"
fi
