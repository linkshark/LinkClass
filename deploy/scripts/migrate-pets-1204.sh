#!/bin/bash
# task-26② 学生宠物保级迁移（恰 2 行，裸 SQL 保级，API PUT 会清零不可用）
#   guang-chaohao(lv4/exp200) → yinglong    tuntun(lv6/exp500) → xiaolongzhou
# 真库=容器 /data/pet-garden.db（宿主 /mnt/docker/classanimal/data/pet-garden.db）。
# 诱饵警告：宿主机 server/pet-garden.db(死副本) 与 overlay2 镜像层残留 DB 文件一律不碰；禁止 cp 活库（WAL 撕裂）。
# 前置：新版(38 目录)已发布并在跑。任何断言失败 → js 侧自动回滚，本脚本非零退出。
set -euo pipefail
DEST=${DEST:-openwrt}
# 9143 是 nginx TLS 口（http:// 会 400；IP 直连证书 CN 不匹配要 -k）——quality2 干跑实测
BASE=${BASE:-https://192.168.50.5:9143/pet-garden}
TS=$(date +%y%m%d-%H%M%S)
cd "$(dirname "$0")/../.."

PW=$(ssh "$DEST" "docker exec classanimal printenv TEACHER_PASSWORD")
TOKEN=$(curl -sfk -X POST "$BASE/api/auth/teacher" -H 'content-type: application/json' \
  -d "{\"password\":\"$PW\"}" | /usr/bin/python3 -c 'import sys,json;print(json.load(sys.stdin)["token"])')
[ -n "$TOKEN" ] || { echo "FATAL: 教师登录失败"; exit 1; }

echo "== 1) 迁移前逻辑快照 (/api/backup，非 cp 活库) =="
curl -sfk "$BASE/api/backup" -H "Authorization: Bearer $TOKEN" \
  -o docs/backups/pre-migration-$TS.json
/usr/bin/python3 - "$TOKEN" <<'PY'
import json,sys
b=json.load(open([p for p in __import__('glob').glob('docs/backups/pre-migration-*.json')][-1]))
n=len(b.get('students',[]))
assert n==43, f'Q-107 备份不完整 students={n}!=43（user_id 过滤嫌疑），中止'
tgt=[s for s in b['students'] if s.get('petType') in ('guang-chaohao','tuntun') or s.get('pet_type') in ('guang-chaohao','tuntun')]
done=[s for s in b['students'] if (s.get('petType') or s.get('pet_type')) in ('yinglong','xiaolongzhou')]
print(f'快照 OK：students=43，命中待迁 {len(tgt)} 人（预期 2 或 0=已迁）：',
      [(s.get('id'), s.get('petType') or s.get('pet_type'), s.get('petLevel') or s.get('pet_level')) for s in tgt])
assert len(tgt)==2 or (len(tgt)==0 and len(done)==2), f'预检：待迁 {len(tgt)} 人且已完成 {len(done)} 人，与预期(2 或 0+2)不符，中止'
if len(tgt)==0: print('预检判定：目标各1且源宠0 → 疑似已迁移，继续交给 js 幂等确认(ALREADY-MIGRATED)')
PY

echo "== 2) 容器内单事务迁移（7 断言，失败自动回滚） =="
ssh "$DEST" "docker exec -i -w /app/server classanimal node -" < deploy/scripts/migrate-pets-1204.js

echo "== 3) 迁移后快照留档 =="
curl -sfk "$BASE/api/backup" -H "Authorization: Bearer $TOKEN" \
  -o docs/backups/post-migration-$TS.json
echo "DONE. 快照：docs/backups/{pre,post}-migration-$TS.json（此目录已 gitignore，勿 commit）"
