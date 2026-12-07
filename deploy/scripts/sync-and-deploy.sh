#!/bin/bash
# =============================================================================
# ClassAnimal 发布流水线（deployer 值守用）
# Mac 工作区 → iStoreOS /mnt/docker/classanimal → 重建容器 → 外网全量验证
#
# 用法（Mac 上）：
#   bash deploy/scripts/sync-and-deploy.sh [备注]
# 前置：core-dev 已 commit（脚本会打 git log 前 3 条，部署版本=工作区当前状态）
# 幂等：重复执行安全（tar 覆盖 + up -d --build 重建）。数据在 iStoreOS data/ 卷。
# =============================================================================
set -uo pipefail

REPO="${REPO:-/Users/shark/develop/ClassAnimal}"
DEST=root@192.168.50.5
DIR=/mnt/docker/classanimal
NOTE="${1:-release}"

cd "$REPO" || exit 1
echo "== 部署版本（git log 前 3）=="
git log --oneline -3
echo "== 未提交改动（若有则一并同步工作区状态）=="
git status --short | head -10

TAR=/tmp/ca-sync-$(date +%H%M).tgz
# 教训(12-03 Q-101)：bsdtar 的 --exclude 对"无斜杠模式"会匹配路径任意一段——`--exclude=data`
# 曾把 src/data/ 整棵树静默排除数月，前端永远构建旧 pets.ts（假发布根因）。
# 结论：放弃 tar 排除语义，用 find 显式生成清单。
find . \( -name .git -o -name node_modules \) -prune -o -type f \
  ! -path './dist/*' ! -path './data/*' ! -path './deploy/data/*' \
  ! -path './deploy/logs/*' ! -path './docs/research/*' ! -name 'pet-garden.db' \
  ! -path './assets/pets/_archived/*' ! -path './docs/backups/*' \
  -print > /tmp/ca-filelist.txt
[ "$(wc -l < /tmp/ca-filelist.txt)" -gt 1000 ] || { echo "!! 文件清单异常少"; exit 1; }
grep -q 'src/data/pets.ts' /tmp/ca-filelist.txt || { echo "!! 清单缺 src/data/pets.ts"; exit 1; }
tar czf "$TAR" --format=gnutar -T /tmp/ca-filelist.txt || { echo "!! tar 失败"; exit 1; }
echo "== 同步 $(du -h "$TAR" | cut -f1) → iStoreOS =="
scp -q "$TAR" "$DEST:/tmp/ca-sync.tgz" || { echo "!! scp 失败"; exit 1; }

# 传输完整性：本地与远端 tgz md5 必须一致
LMD5=$(md5 -q "$TAR" 2>/dev/null || md5sum "$TAR" | cut -d' ' -f1)
RMD5=$(ssh -o BatchMode=yes "$DEST" "md5sum /tmp/ca-sync.tgz | cut -d' ' -f1")
[ "$LMD5" = "$RMD5" ] || { echo "!! tgz 传输校验失败 local=$LMD5 remote=$RMD5"; exit 1; }
rm -f "$TAR"

# 哨兵文件：解包后逐个比对内容哈希，防任何环节的静默漏解
SENTINELS="src/data/pets.ts src/pages/Home.vue server/index.js server/routes/auth.js assets/pets/catalog.json deploy/docker-compose.yml"
SENTINEL_HASHES=$(for f in $SENTINELS; do (cd "$REPO" && (md5 -q "$f" 2>/dev/null || md5sum "$f" | cut -d' ' -f1)); done | tr '\n' ' ')

ssh -o BatchMode=yes "$DEST" "ALLOW_SAME_IMAGE=${ALLOW_SAME_IMAGE:-0} bash -s" <<EOF
set -e
cd $DIR
# Q-112：tar 只覆盖不删除——下架宠旧图会永久残留($DIR 顶层即仓库布局：public/ assets/，无 src/ 前缀)。
# 清理前先证明 tar 里真有在售素材（quality2 真 tar 实测 grep -qx 命中），防"清了旧的又没解出新的"
tar tzf /tmp/ca-sync.tgz | grep -qx './public/pets/unicorn/lv1.png' || { echo "!! tar 里没有在售素材，拒绝清理旧目录"; exit 1; }
rm -rf public/pets assets/pets
tar xzf /tmp/ca-sync.tgz
rm /tmp/ca-sync.tgz
echo "== 哨兵文件校验 =="
set -- $SENTINEL_HASHES
for f in $SENTINELS; do
  r=\$(md5sum "\$f" | cut -d' ' -f1)
  if [ "\$r" != "\$1" ]; then echo "!! 解包不完整: \$f (local=\$1 remote=\$r)"; exit 1; fi
  shift
done
echo "sentinels OK"
# ---- nginx 配置入仓并幂等安装（蓝绿切换点 = upstream 的 ACTIVE 行）----
# 坑（12-04 实测）：主 nginx.conf 是**逐个文件 include** 的，不是 conf.d/*.conf 通配——
# 光把 classanimal-upstream.conf 拷进去不生效，nginx -t 会报 host not found，而且磁盘上
# 的 server 块已引用该 upstream，一旦 nginx 重启就会整体起不来。故必须先补 include。
if ! grep -q 'classanimal-upstream.conf' /etc/nginx/nginx.conf; then
  cp /etc/nginx/nginx.conf "/etc/nginx/nginx.conf.bak-bg-\$(date +%H%M%S)"
  sed -i 's|^\(\s*\)include /etc/nginx/conf.d/pet-443.conf;|\1include /etc/nginx/conf.d/classanimal-upstream.conf;  # ClassAnimal 蓝绿 upstream\n\1include /etc/nginx/conf.d/pet-443.conf;|' /etc/nginx/nginx.conf
  echo "  nginx.conf 已补 classanimal-upstream include（原文件备份为 .bak-bg-<时间>）"
fi
NG_CHANGED=0
for f in classanimal-upstream.conf pet-9143.conf pet-443.conf; do
  if [ -f "/etc/nginx/conf.d/\$f" ] && cmp -s "deploy/nginx/\$f" "/etc/nginx/conf.d/\$f"; then
    continue
  fi
  cp "deploy/nginx/\$f" "/etc/nginx/conf.d/\$f"
  NG_CHANGED=1
  echo "  nginx conf 更新: \$f"
done
if [ "\$NG_CHANGED" = "1" ]; then
  if nginx -t >/tmp/nginx-t-deploy.log 2>&1; then
    /etc/init.d/nginx reload >/dev/null 2>&1 && echo "  nginx 已重载"
  else
    echo "!! nginx -t 没过（详见 /tmp/nginx-t-deploy.log）—— 保持旧配置继续跑，本次不 reload"
  fi
fi
echo "== 构建镜像（compose build + 镜像ID比对）=="
cd $DIR
old_img=\$(docker images -q classanimal:latest | head -1)
docker compose -f deploy/docker-compose.yml build 2>&1 | tail -40
new_img=\$(docker images -q classanimal:latest | head -1)
# 教训(Q-101)：这台机器 docker compose build 失败也返回 0，退出码不可信，必须比对镜像 ID
if [ -z "\$new_img" ]; then
  echo "!! COMPOSE BUILD 没产出镜像 old=\$old_img new=\$new_img —— 判定构建失败，中止发布"
  exit 1
fi
if [ "\$old_img" = "\$new_img" ]; then
  # 只改配置/脚本/素材（不进镜像）时镜像 ID 本来就不变。此时要显式放行，
  # 否则会被当成"静默构建失败"（Q-101 教训）误杀。
  if [ "\${ALLOW_SAME_IMAGE:-0}" = "1" ]; then
    echo "image 未变（ALLOW_SAME_IMAGE=1 显式放行：本次为配置/素材类发布）"
  else
    echo "!! COMPOSE BUILD 未产生新镜像 old=\$old_img new=\$new_img —— 判定构建失败，中止发布（确属配置类发布请加 ALLOW_SAME_IMAGE=1）"
    exit 1
  fi
fi
echo "image updated: \$old_img -> \$new_img"
# ---- 蓝绿发布（2026-12-04 lead）：旧容器全程不停 ----
# 先在新端口 3003 起 canary → 健康/前端双检 → nginx 上游平滑切过去。
# 任何一步失败都只影响 canary，线上仍是旧版本一行没动。
sh deploy/scripts/bg-start.sh
echo "== 容器状态 =="
docker inspect classanimal --format 'restart={{.HostConfig.RestartPolicy.Name}} status={{.State.Status}}'
docker inspect classanimal-canary --format 'canary=status={{.State.Status}}' 2>/dev/null || true
EOF
RC=$?
[ $RC -ne 0 ] && { echo "!! iStoreOS 侧失败 rc=$RC"; exit 1; }

echo "== 外部验收（Q-103：探测搬到路由器上 + DoH 钉真实公网 IP）=="
# 根因（这次是发布后假 FAIL 循环的源头）：这一段原先在 **Mac 本机** curl 线上域名。
# Mac 上的本机 resolver/TUN 代理会接管出站，返回的是 fake-IP 而不是真实公网 IP：
#   12-03 实测  dig +short pet.19960311.xyz     = 198.18.5.170  ← 198.18.0.0/15 fake-IP 段
#               DoH pet.19960311.xyz            = 183.159.124.105 ← 真实公网 IP
# 探的是代理不是白板那条真实链路 → 假 FAIL → 本脚本非零退出；可此时容器早已发好
# → watcher 每 180s 重跑整条发布 → 白板反复掉线。（谁劫持的无关键，--resolve 钉 IP 对谁都免疫。）
# 修法参照 docs/quality/gate-recheck.sh 的 C 段（该文件只读，未改）：
#   ① 探测全部 ssh 到路由器执行（与白板同一出口）；
#   ② 域名先用 DNS-over-HTTPS 解析出真实公网 IP，再 curl --resolve 钉住 → 本机 DNS、Tailscale、
#      路由器本地 resolver 统统绕开；
#   ③ 一次 ssh 会话跑完全部探测（逐只开 ssh 会慢到分钟级）。
# 判定口径（Q-103 的核心教训，别再犯）：
#   · FAIL = 探测拿到了"明确的错误答案"（连上了但内容/状态不对）→ 非零退出，该重发就重发；
#   · SKIP = 探测本身做不了（DoH 拿不到 A 记录等）→ 不计失败。验尸工具坏了不该把已发好的版本判死；
#   · A0 锚点在路由器本机 127.0.0.1:3002 上验"新版前端确实在运行"，不碰 DNS/TLS/DNAT/证书，
#     它始终致命 —— 有它在，B 段被 SKIP 时发布依然有硬证据，没它（ssh 都断了）才判致命。
#   · C 段是别的服务/旁路口，不在 ClassAnimal 发布面上：它们挂了重发 ClassAnimal 也不会好，
#     只会让白板反复掉线，故只 WARN 不否决（这条是本次有意改的语义，已在交付说明里列出）。
EXT_LOG="/tmp/ca-ext-verify-$(date +%H%M%S).txt"
# ⚠️ 写法约束（12-03 实测）：Mac 上 `bash` 是 /bin/bash 3.2.57，它会把 `X=$(ssh ... <<'EOF' ... )`
#    里的 heredoc 正文当 shell 代码解析（正文里的 `)` 会提前闭合命令替换）→ 整脚本 syntax error，
#    发布还没开始就挂。所以这里用**顶层 heredoc + 输出重定向到文件**（与本文件前面 ssh 部署段同一写法）。
ssh -o BatchMode=yes "$DEST" bash -s <<'REMOTE_EOF' > "$EXT_LOG" 2>&1
set -u
# 蓝绿下"对外真正服务的那一端"由 upstream 的 ACTIVE 行决定（发布中被切到 canary 3003），
# 验收必须打这一端，否则会拿旧容器（3002）的指纹去判新版，造成假 FAIL。
ACTIVE_PORT=$(sed -n 's/.*server 127\.0\.0\.1:\(300[0-9]\) max_fails.*/\1/p' /etc/nginx/conf.d/classanimal-upstream.conf 2>/dev/null | head -1)
PORT=${ACTIVE_PORT:-3002}
LOCAL="http://127.0.0.1:$PORT"
HOST=pet.19960311.xyz
PUBPORT=9443
ok=0; fail=0; skip=0; warn=0
anchor=fail

say() { echo "  $*"; }

# DoH 解析：不能用 grep -o '[0-9.]*'，会先撞上 JSON 里的 "Status":0 → IP=0 → 假失败
# （和 try_curl 同理，抖一次就重试一次，别白白把整段 B 判成 SKIP 丢掉外部证据）
doh_ip() {
  d_i=0; d_ip=""
  while [ "$d_i" -lt 2 ]; do
    d_ip=$(curl -s -m 10 "https://dns.alidns.com/resolve?name=$1&type=A" 2>/dev/null \
      | grep -oE '([0-9]{1,3}\.){3}[0-9]{1,3}' | head -1)
    [ -n "$d_ip" ] && { printf '%s' "$d_ip"; return 0; }
    d_i=$((d_i+1)); sleep 2
  done
  printf '%s' "$d_ip"
}
ip_ok() { printf '%s' "$1" | grep -qE '^([0-9]{1,3}\.){3}[0-9]{1,3}$'; }

# 容器刚 up 时外部口可能抖一下；沿用旧版"瞬时抖动重试一次"的容忍度（少了它会平白多制造假 FAIL）。
# 只重试"根本没拿到东西"（连接失败/空响应）；拿到明确答案（哪怕是错误码/错误内容）不重试，
# 免得把真故障重试成绿灯。
try_curl() {
  t_i=0; t_out=""
  while [ "$t_i" -lt 2 ]; do
    t_out=$(curl -sk "$@" 2>/dev/null)
    [ -n "$t_out" ] && { printf '%s' "$t_out"; return 0; }
    t_i=$((t_i+1)); sleep 2
  done
  printf '%s' "$t_out"
}

# ---- A0 锚点：路由器本机，证明"新版真的在线上"（Q-101：SPA 兜底会伪装 200，必须验内容指纹）----
JS=$(try_curl -m 15 "$LOCAL/pet-garden/" | grep -oE 'assets/[A-Za-z0-9_-]+\.js' | head -1)
if [ -z "$JS" ]; then
  say "FAIL A0 本机 index.html 取不到 bundle 文件名（前端没起来？）"; fail=$((fail+1))
else
  HIT=$(try_curl -m 25 "$LOCAL/pet-garden/$JS" | grep -c 'west-highland')
  if [ "${HIT:-0}" -gt 0 ]; then
    say "OK   A0 本机 bundle $JS 含 west-highland —— 新版前端确已在运行"; ok=$((ok+1)); anchor=pass
  else
    say "FAIL A0 本机 bundle $JS 不含 west-highland —— 线上还是旧前端"; fail=$((fail+1))
  fi
  PCT=$(try_curl -o /dev/null -m 10 -w '%{content_type}' "$LOCAL/pet-garden/pets/west-highland/lv8.png")
  case "$PCT" in
    *image/png*) say "OK   A0 本机素材 west-highland/lv8.png Content-Type=$PCT"; ok=$((ok+1));;
    *) say "FAIL A0 本机素材 west-highland/lv8.png Content-Type=$PCT（SPA 兜底 = 旧构建）"; fail=$((fail+1));;
  esac
fi
echo "ANCHOR=$anchor"

# ---- B 外部真实链路：DoH 取真实公网 IP + --resolve 钉住（quality2 已在这台机器实测过的形态）----
IP=$(doh_ip "$HOST")
if ! ip_ok "$IP"; then
  say "SKIP B 外部三连：DoH 取 $HOST 的 A 记录失败（得到 '$IP'）—— 不计失败，见上方判定口径"
  skip=$((skip+4))
else
  say "   真实公网 IP = $IP"
  P=$(try_curl -m 12 -w $'\n%{http_code}' --resolve "$HOST:$PUBPORT:$IP" "https://$HOST:$PUBPORT/pet-garden/")
  C=$(printf '%s' "$P" | tail -1)
  if [ "$C" = "200" ] && printf '%s' "$P" | grep -q 'id="app"' && printf '%s' "$P" | grep -q '/pet-garden/assets/'; then
    say "OK   B1 外网应用页 HTTP 200 + 含 app 挂载点与资源路径(via $IP)"; ok=$((ok+1))
  else
    say "FAIL B1 外网应用页异常 HTTP=$C (via $IP)"; fail=$((fail+1))
  fi

  WS=$(try_curl -m 12 --resolve "$HOST:$PUBPORT:$IP" "https://$HOST:$PUBPORT/pet-garden/socket.io/?EIO=4&transport=polling")
  if printf '%s' "$WS" | grep -q '"sid"'; then say "OK   B2 外网 WS polling 返回 sid"; ok=$((ok+1))
  else say "FAIL B2 外网 WS polling 无 sid"; fail=$((fail+1)); fi

  ACT=$(try_curl -o /dev/null -m 10 -w '%{content_type}' --resolve "$HOST:$PUBPORT:$IP" "https://$HOST:$PUBPORT/pet-garden/pets/west-highland/lv8.png")
  case "$ACT" in
    *image/png*) say "OK   B3 外网素材 west-highland/lv8.png image/png"; ok=$((ok+1));;
    *) say "FAIL B3 外网素材 Content-Type=$ACT"; fail=$((fail+1));;
  esac

  EJS=$(printf '%s' "$P" | grep -oE 'assets/[A-Za-z0-9_-]+\.js' | head -1)
  if [ -n "$EJS" ]; then
    EHIT=$(try_curl -m 25 --resolve "$HOST:$PUBPORT:$IP" "https://$HOST:$PUBPORT/pet-garden/$EJS" | grep -c 'west-highland')
    if [ "${EHIT:-0}" -gt 0 ]; then say "OK   B4 外网 bundle $EJS 含 west-highland"; ok=$((ok+1))
    else say "FAIL B4 外网 bundle $EJS 不含 west-highland —— 外网仍旧前端"; fail=$((fail+1)); fi
  else
    say "FAIL B4 外网 index.html 取不到 bundle 名"; fail=$((fail+1))
  fi

  # 证书（新增项，只 WARN：它不在原脚本的否决集里，我不拿没在这条流水线上跑过的断言去否决发布）
  CN=$(echo | openssl s_client -connect "$IP:$PUBPORT" -servername "$HOST" 2>/dev/null | openssl x509 -noout -subject 2>/dev/null)
  if printf '%s' "$CN" | grep -q "$HOST"; then say "OK   B5 证书 $CN"; ok=$((ok+1))
  else say "WARN B5 证书主体异常：'$CN'（不否决发布，请人工确认）"; warn=$((warn+1)); fi
fi

# ---- C 旁路口 / 其它服务回归：不在本次发布面上，异常只 WARN ----
wcheck() {
  w_n="$1"; w_want="$2"; w_scheme="$3"; w_host="$4"; w_port="$5"; w_path="$6"
  w_ip=$(doh_ip "$w_host")
  if ! ip_ok "$w_ip"; then say "WARN $w_n SKIP（DoH 取不到 $w_host）"; warn=$((warn+1)); return; fi
  w_b=$(try_curl -m 12 -w $'\n%{http_code}' --resolve "$w_host:$w_port:$w_ip" "$w_scheme://$w_host:$w_port$w_path")
  w_c=$(printf '%s' "$w_b" | tail -1)
  case "$w_c" in 2*|3*) : ;; *) say "WARN $w_n HTTP=$w_c (via $w_ip)"; warn=$((warn+1)); return;; esac
  if [ "$w_want" = "*" ] || printf '%s' "$w_b" | grep -qF -- "$w_want"; then
    say "OK   $w_n (HTTP $w_c via $w_ip)"; ok=$((ok+1))
  else
    say "WARN $w_n 已连通但内容不含期望串（不否决发布）"; warn=$((warn+1))
  fi
}
wcheck "C1 443 应用页(仅家宽)"    "id=\"app\""     https  pet.19960311.xyz    443   /pet-garden/
wcheck "C2 5560 冒烟口健康"       '"status":"ok"'  http   19960311.xyz        5560  /api/health
wcheck "C3 回归 monitor55180"     "*"              https  monitor.19960311.xyz 55180 /
wcheck "C4 回归 istore55181"      "*"              https  19960311.xyz        55181 /
wcheck "C5 回归 agents-anywhere55174" "*"          https  19960311.xyz        55174 /

echo "EXT_COUNTS|$ok|$fail|$skip|$warn"
exit 0
REMOTE_EOF
EXT_RC=$?
echo "  （验收原始输出留档：${EXT_LOG}）"
cat "$EXT_LOG"

# 蓝绿：验收不过 = 把流量切回旧版本（旧容器一直活着，秒级恢复），canary 留作现场
bg_rollback() {
  echo "  ↩️ 蓝绿回滚：流量切回旧版本（旧容器未停，用户无感），canary 保留排查"
  ssh -o BatchMode=yes "$DEST" "cd $DIR && sh deploy/scripts/bg-switch.sh 3002 3003" \
    || echo "  !! 回滚命令也失败，请立刻手工执行：ssh openwrt 'cd $DIR && sh deploy/scripts/bg-switch.sh 3002 3003'"
}

if [ "$EXT_RC" -ne 0 ] || [ ! -s "$EXT_LOG" ]; then
  echo "  ❌ 外部验收 ssh 失败 rc=$EXT_RC（探测链路问题）—— 连锚点都没拿到，判本次验收不成立"
  bg_rollback
  exit 1
fi
ANCHOR=$(grep -oE '^ANCHOR=(pass|fail)$' "$EXT_LOG" | tail -1 | cut -d= -f2)
COUNTS=$(grep '^EXT_COUNTS|' "$EXT_LOG" | tail -1)
if [ -z "$COUNTS" ]; then
  echo "  ❌ 外部验收未跑完（远端没打出 EXT_COUNTS 汇总行）—— 判验收不成立，请人工排查探测脚本"
  exit 1
fi
IFS='|' read -r _ ok fail skip warn <<< "$COUNTS"
echo "== 外部验收汇总: PASS=$ok FAIL=$fail SKIP=$skip WARN=$warn =="
if [ "$ANCHOR" != "pass" ]; then
  echo "  ❌ 锚点 A0 未通过（路由器本机都没验到新版前端）—— 禁止判定发布成立"
  bg_rollback
  exit 1
fi
if [ "${fail:-1}" -ne 0 ]; then
  echo "  ❌ 外部验收有 FAIL 项（探测拿到的是明确错误答案）—— 禁止判定发布成立"
  bg_rollback
  exit 1
fi
[ "${skip:-0}" -eq 0 ] || echo "  ⚠️ 有 $skip 项被 SKIP（探测自身做不了，按 Q-103 口径不否决发布）—— 请手动补跑 GATE_EXTERNAL=1 bash docs/quality/gate-recheck.sh"
[ "${warn:-0}" -eq 0 ] || echo "  ⚠️ 有 $warn 项 WARN（旁路口/其它服务/证书，不在本次发布面上）"

# ---- 蓝绿收尾：验收全绿，把新版本落回 compose 常驻容器（3002），再切回、撤 canary ----
echo "== 蓝绿收尾（常驻容器落位）=="
if ! ssh -o BatchMode=yes "$DEST" "cd $DIR && sh deploy/scripts/bg-finalize.sh"; then
  echo "  ❌ 收尾失败：流量仍在 canary（线上可用），常驻容器未就位 —— 请人工排查后再跑一次 bg-finalize.sh"
  exit 1
fi
echo "== $NOTE 发布完成（零停机：全程无 502 窗口）=="
