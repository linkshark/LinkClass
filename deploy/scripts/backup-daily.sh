#!/bin/sh
# =============================================================================
# 每日自动备份（2026-12-06 为周一试用准备）
#   · 用 better-sqlite3 的在线 backup API 热备，不停服、不撕裂 WAL
#   · 落在容器卷**之外**（/mnt/docker/classanimal-backups），卷坏了也还在
#   · 保留最近 14 天，自动清理更早的
#   · 失败推 bark（老师手机上能收到）
# 用法：sh deploy/scripts/backup-daily.sh
# 建议 cron：10 3 * * * /bin/sh /mnt/docker/classanimal/deploy/scripts/backup-daily.sh >> /tmp/classanimal-backup.log 2>&1
# =============================================================================
set -eu

DEST=${DEST:-/mnt/docker/classanimal-backups}
KEEP=${KEEP:-14}
STAMP=$(date +%Y%m%d-%H%M)
OUT="$DEST/pet-garden-$STAMP.db"

notify() {
  # 家里有 bark；没有就静默
  if [ -x /root/oc-push.sh ]; then
    /root/oc-push.sh "$1" "$2" >/dev/null 2>&1 || true
  fi
}

mkdir -p "$DEST"

# 热备：容器内用 better-sqlite3 的 backup()，只读打开活库，不阻塞写入
if ! docker exec classanimal node -e "
const D = require('/app/server/node_modules/better-sqlite3');
const db = new D('/data/pet-garden.db', { readonly: true });
db.backup('/data/.backup-tmp.db')
  .then(() => { db.close(); console.log('ok'); })
  .catch((e) => { console.error(e.message); process.exit(1); });
" >/dev/null 2>&1; then
  notify "ClassAnimal 备份失败" "容器内热备失败，请检查 docker logs classanimal"
  echo "$(date '+%F %T') backup FAILED (container backup)"
  exit 1
fi

# 从容器卷搬到宿主机目录（卷之外）
if ! cp /mnt/docker/classanimal/data/.backup-tmp.db "$OUT" 2>/dev/null; then
  notify "ClassAnimal 备份失败" "备份文件搬运失败：$OUT"
  echo "$(date '+%F %T') backup FAILED (cp)"
  exit 1
fi
rm -f /mnt/docker/classanimal/data/.backup-tmp.db
chmod 600 "$OUT" 2>/dev/null || true

SIZE=$(wc -c < "$OUT" | tr -d ' ')
# 太小说明备份是空的（正常库里至少有几十 KB）
if [ "$SIZE" -lt 20000 ]; then
  notify "ClassAnimal 备份异常" "备份文件只有 ${SIZE} 字节，可能不完整"
  echo "$(date '+%F %T') backup SUSPICIOUS size=$SIZE"
  exit 1
fi

# 只留最近 N 份
ls -1t "$DEST"/pet-garden-*.db 2>/dev/null | tail -n +$((KEEP + 1)) | while read -r old; do
  rm -f "$old"
done

echo "$(date '+%F %T') backup OK $OUT ($SIZE bytes), kept $(ls -1 "$DEST"/pet-garden-*.db 2>/dev/null | wc -l | tr -d ' ')"
