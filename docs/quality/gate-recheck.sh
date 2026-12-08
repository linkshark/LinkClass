#!/bin/bash
# =============================================================================
# Q-101 复验脚本（quality2 出品，只读，不改任何东西）
# 用途：deployer 做完 force rebuild（--no-cache）之后，跑这个来定 GATE-10/11。
# 核心教训：SPA 兜底会把任何错误路径伪装成 "HTTP 200 + index.html"，
#          所以只看 HTTP 状态码必然假绿 —— 本脚本一律断言 Content-Type。
#
# 用法：
#   bash docs/quality/gate-recheck.sh            # 只跑内网探针（快，~15s）
#   GATE_EXTERNAL=1 bash docs/quality/gate-recheck.sh   # 加跑外部采样（C0-C4 需 ssh openwrt；C5 为 Mac 侧 443 直探）
# 退出码：0=全绿可发布；1=有失败项（禁止审批）
# =============================================================================
set -u
DEST="${DEST:-root@192.168.50.5}"
APP_PORT="${APP_PORT:-3002}"
REPO="${REPO:-/Users/shark/develop/ClassAnimal}"
cd "$REPO" || exit 2
FAIL=0
say() { echo "$@"; }
die() { echo "❌ $*"; FAIL=1; }

# --- 断言 1：bundle 必须包含新批次宠物 id（证明前端 dist 真的重建了）---
# ⚠ 必须在**远程**取 index：Mac 上的 127.0.0.1:3002 是本地 dev server，哈希完全不同，
#    在本地取会拿到一个远程不存在的 bundle 名（返回 493B 兜底页），误判成"白屏"。
JS=$(ssh -o BatchMode=yes "$DEST" "curl -s -m 15 http://127.0.0.1:$APP_PORT/pet-garden/" 2>/dev/null | grep -oE 'assets/[A-Za-z0-9_-]+\.js' | head -1)
if [ -z "$JS" ]; then
  die "拿不到 bundle 文件名（前端没起来？）"
else
  BUNDLE=$(ssh -o BatchMode=yes "$DEST" "curl -s -m 30 -w '\n%{content_type}' http://127.0.0.1:$APP_PORT/pet-garden/$JS" 2>/dev/null)
  CT=$(printf '%s' "$BUNDLE" | tail -1)
  BODY=$(printf '%s' "$BUNDLE" | sed '$d')
  SIZE=$(printf '%s' "$BODY" | wc -c | tr -d ' ')
  case "$CT" in
    *javascript*) : ;;
    *) die "bundle $JS 返回的不是 javascript（content_type=$CT, ${SIZE}B）→ SPA 兜底页，资源缺失 = 大屏白屏";;
  esac
  HIT=$(printf '%s' "$BODY" | grep -c west-highland)
  if [ "$HIT" -gt 0 ]; then say "✅ A bundle=$JS (${SIZE}B) 含基线 id west-highland×$HIT → dist 已重建"
  else die "bundle=$JS (${SIZE}B) 里 grep -c west-highland = 0 → **前端 dist 还是旧的，缓存没破**"; fi
fi

# --- 断言 2：catalog 里每一只的 lv1.png 必须是 image/png（逐个，不看状态码）---
# ⚠️ 期望集必须来自 catalog.json，不能 `ls public/pets`：ls 派生会让"某只的图整个消失"变成静默通过（假绿陷阱）
IDS=$(python3 -c "import json;print(' '.join(p['id'] for p in json.load(open('assets/pets/catalog.json'))['pets']))")
TOTAL=$(echo "$IDS" | wc -w | tr -d ' ')
[ "$TOTAL" -ge 1 ] || die "catalog 解析出的宠物数 = 0，检查 assets/pets/catalog.json"
say "   期望集 = catalog 的 $TOTAL 只（口径：只检上架目录，孤儿素材目录不混进来）"
# 一次 ssh 会话跑完全部探测（逐只开 ssh 会慢到分钟级）
RES=$(printf '%s\n' $IDS | ssh -o BatchMode=yes "$DEST" '
while read id; do
  [ -z "$id" ] && continue
  ct=$(curl -s -o /dev/null -m 5 -D - "http://127.0.0.1:'"$APP_PORT"'/pet-garden/pets/$id/lv1.png" | grep -i "^content-type" | tr -d "\r")
  case "$ct" in *image/png*) : ;; *) echo "$id" ;; esac
done' 2>/dev/null)
OK=$(( TOTAL - $(printf '%s' "$RES" | grep -c . ) ))
BROKEN=$(printf '%s' "$RES" | tr '\n' ' ')
if [ "$OK" = "$TOTAL" ]; then say "✅ B 素材 $OK/$TOTAL 全部 image/png"
else die "素材只有 $OK/$TOTAL 是真 PNG，缺 $((TOTAL-OK)) 只 → $BROKEN"; fi

# --- 断言 3：外部视角采样（真实公网 IP，绕 Tailscale 假路径；C5 = Mac 侧 443 主入口直探）---
if [ "${GATE_EXTERNAL:-0}" = "1" ]; then
  # 注意：不能用 grep -o '[0-9.]*'，会先撞上 JSON 的 "Status":0 → IP=0 → 假失败
  IP=$(ssh -o BatchMode=yes "$DEST" "curl -s 'https://dns.alidns.com/resolve?name=pet.19960311.xyz&type=A' | grep -oE '([0-9]{1,3}\.){3}[0-9]{1,3}' | head -1" 2>/dev/null)
  if ! echo "$IP" | grep -qE '^([0-9]{1,3}\.){3}[0-9]{1,3}$'; then die "C0 DoH 取 IP 失败（得到 '$IP'）"
  else
    say "   真实公网 IP = $IP"
    PAGE=$(ssh -o BatchMode=yes "$DEST" "curl -s -m 12 -w '\n%{http_code}' --resolve pet.19960311.xyz:9443:$IP 'https://pet.19960311.xyz:9443/pet-garden/'" 2>/dev/null)
    CODE=$(printf '%s' "$PAGE" | tail -1)
    if [ "$CODE" = "200" ] && printf '%s' "$PAGE" | grep -q 'id="app"' && printf '%s' "$PAGE" | grep -q '/pet-garden/assets/'; then say "✅ C1 外网页面 200 + 应用挂载点与资源路径正常"
    else die "C1 外网页面异常 code=$CODE"; fi

    WS=$(ssh -o BatchMode=yes "$DEST" "curl -s -m 12 --resolve pet.19960311.xyz:9443:$IP 'https://pet.19960311.xyz:9443/pet-garden/socket.io/?EIO=4&transport=polling'" 2>/dev/null)
    if printf '%s' "$WS" | grep -q '"sid"'; then say "✅ C2 WS polling 返回 sid"
    else die "C2 WS polling 无 sid"; fi

    CN=$(ssh -o BatchMode=yes "$DEST" "echo | openssl s_client -connect $IP:9443 -servername pet.19960311.xyz 2>/dev/null | openssl x509 -noout -subject 2>/dev/null" )
    if printf '%s' "$CN" | grep -q 'CN=pet.19960311.xyz'; then say "✅ C3 证书 $CN"
    else die "C3 证书不对：$CN"; fi

    # 外部素材抽验（内网绿了不代表 DNAT 链上素材也对）
    # ⚠️ 抽样必须是"当前 catalog 里真的在售"的宠物：12-03 目录精简后 long-changjing/biandelong 已下架，
    #    再抽它们会造成 07:00 假 FAIL。这里抽 独角兽基线 + 新批次 + 两个迁移目标（顺带证明换上去的宠物真能取到图）
    EXT_OK=0
    EXT_N=0
    for id in unicorn shiba fenghuang dazi-huoshan; do
      EXT_N=$((EXT_N+1))
      ct=$(ssh -o BatchMode=yes "$DEST" "curl -s -o /dev/null -m 8 -D - --resolve pet.19960311.xyz:9443:$IP 'https://pet.19960311.xyz:9443/pet-garden/pets/$id/lv1.png'" 2>/dev/null | grep -i '^content-type' | tr -d '\r')
      case "$ct" in *image/png*) EXT_OK=$((EXT_OK+1));; *) die "C4 外网素材 $id 不是 png：$ct";; esac
    done
    [ "$EXT_OK" = "$EXT_N" ] && say "✅ C4 外网素材 $EXT_OK/$EXT_N image/png（在售采样 unicorn/shiba/fenghuang/dazi-huoshan）"
  fi

  # C5 外网 443（主 HTTPS 入口）采样 —— 12-03 用户要求固定 443 防回归（Mac 侧直探）：
  # Mac 本机 DNS 被 TUN 代理劫持（Q-103 假 IP），故 IP 用与 C0 同口径的 DoH 拿；
  # curl 不加 -k：证书链断 → HTTP=000 红；SAN 必须含域名（抓换错证书）；200+页面串（抓错站点）。
  IP443=$(curl -s -m 10 'https://dns.alidns.com/resolve?name=pet.19960311.xyz&type=A' 2>/dev/null | grep -oE '([0-9]{1,3}\.){3}[0-9]{1,3}' | head -1)
  if ! echo "$IP443" | grep -qE '^([0-9]{1,3}\.){3}[0-9]{1,3}$'; then die "C5 DoH 取 pet.19960311.xyz A 记录失败（得到 '$IP443'）"
  else
    P443=$(curl -s -m 20 -w $'\n%{http_code}' --resolve pet.19960311.xyz:443:$IP443 'https://pet.19960311.xyz/pet-garden/' 2>/dev/null)
    CODE443=$(printf '%s' "$P443" | tail -1)
    SAN443=$(echo | openssl s_client -connect $IP443:443 -servername pet.19960311.xyz 2>/dev/null | openssl x509 -noout -text 2>/dev/null | grep -A1 'Subject Alternative Name' | tail -1 | grep -o 'DNS:pet\.19960311\.xyz')
    if [ "$CODE443" = "200" ] && [ -n "$SAN443" ] && printf '%s' "$P443" | grep -q 'id="app"' && printf '%s' "$P443" | grep -q '/pet-garden/assets/'; then say "✅ C5 外网 443 TLS 握手成功 + 证书 SAN=${SAN443} + HTTP 200（via ${IP443}）"
    else die "C5 外网 443 异常：HTTP=$CODE443 SAN=[${SAN443}]（via ${IP443}）—— 证书链断/换错证书/错站点？"; fi
  fi
fi

echo "------------------------------------------------------------"
if [ "$FAIL" = "0" ]; then echo "🟢 GATE RECHECK = PASS → 发布成立；收尾只允许手动对齐 deploy/.deployed-state"
  echo "   ⚠️ 不要写 docs/quality/APPROVED_COMMIT —— 它会让 watcher 进入 Q-104 的 180s 无限重建循环"
  exit 0
else echo "🔴 GATE RECHECK = FAIL → 禁止审批发布"; exit 1; fi
