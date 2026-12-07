#!/bin/bash
# 独立自动发布 watcher（不依赖任何代理存活）
# 逻辑：每 180s 检查 git HEAD+工作区；HEAD 有变化且 tree clean 且 quality 已审批（APPROVED_COMMIT==HEAD）→ 发布
# 审批门禁（用户要求：监督审完版之后才发外网）：docs/quality/APPROVED_COMMIT 内容为已批准 commit hash
# 状态标记：deploy/.deployed-state（HEAD hash）
set -u
REPO=/Users/shark/develop/ClassAnimal
MARKER="$REPO/deploy/.deployed-state"
APPROVAL="$REPO/docs/quality/APPROVED_COMMIT"
LOG="$REPO/deploy/logs/auto-deploy.log"
mkdir -p "$REPO/deploy/logs"

log() { echo "[$(date '+%m-%d %H:%M:%S')] $*" | tee -a "$LOG"; }

last=""
log "auto-deploy watcher started (pid $$, review-gate ON)"
while true; do
  cd "$REPO" || { sleep 60; continue; }
  head=$(git rev-parse HEAD 2>/dev/null)
  # 只盯运行时代码/资产路径的 tracked 改动（untracked 与 docs 不阻塞发布）
  dirty=$(git status --porcelain -- src server public assets package.json package-lock.json vite.config.ts tsconfig.json tailwind.config.js index.html 2>/dev/null | grep -v '^??' | wc -l | tr -d ' ')
  deployed=$(cat "$MARKER" 2>/dev/null || echo "")
  approved=$(cat "$APPROVAL" 2>/dev/null | tr -d '[:space:]')
  if [ "$head" != "$deployed" ] && [ "$dirty" = "0" ]; then
    if [ "$head" = "$approved" ]; then
      log "CHANGE: $deployed -> $head (clean + APPROVED) → deploying..."
      if bash "$REPO/deploy/scripts/sync-and-deploy.sh" "auto: $head" >> "$LOG" 2>&1; then
        echo "$head" > "$MARKER"
        log "DEPLOYED: $head OK"
      else
        log "DEPLOY FAILED at $head — will retry next cycle (marker unchanged)"
      fi
    else
      if [ "$last" != "$head:wait" ]; then
        log "WAITING-REVIEW: $head (tree clean, quality 未审批) — 审批文件 $APPROVAL"
        last="$head:wait"
      fi
    fi
  elif [ "$head" != "$deployed" ]; then
    # tree dirty：等 commit 落地（避免部署半成品）
    last=""
  fi
  sleep 180
done
