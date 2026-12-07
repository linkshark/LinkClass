#!/bin/bash
# =============================================================================
# ClassAnimal 值守验证：iKuai 周日 03:35 自动重启后网络路径 + 容器 + 数据体检
# 用法（Mac 上）：bash deploy/scripts/watchdog-check.sh
# 输出：逐项 ✅/❌ + 汇总；全绿 exit 0，有失败 exit 1
# =============================================================================
set -uo pipefail
ok=0; fail=0
pass(){ echo "  ✅ $1"; ok=$((ok+1)); }
bad(){ echo "  ❌ $1${2:-}"; fail=$((fail+1)); }

echo "== 1) 外网链路 =="
h=$(curl -sk -m 15 -o /dev/null -w "%{http_code}" https://pet.19960311.xyz/pet-garden/ 2>/dev/null)
[ "$h" = "200" ] && pass "443 应用页 200" || bad "443 应用页 http=$h"
h=$(curl -s -m 15 http://19960311.xyz:5560/api/health 2>/dev/null)
echo "$h" | grep -q '"status":"ok"' && pass "5560 冒烟口健康" || bad "5560 冒烟口: ${h:0:80}"

echo "== 2) 回归现有服务 =="
for spec in "monitor55180|https://monitor.19960311.xyz:55180/" \
            "istore55181|https://19960311.xyz:55181/" \
            "agents-anywhere55174|https://19960311.xyz:55174/" \
            "apex8790|http://19960311.xyz:8790/"; do
  name=${spec%%|*}; url=${spec#*|}
  code=$(curl -sk -m 12 -o /dev/null -w "%{http_code}" "$url" 2>/dev/null)
  [ "$code" = "200" ] && pass "$name 200" || bad "$name http=$code"
done

echo "== 3) iStoreOS 容器 =="
out=$(ssh -o BatchMode=yes -o ConnectTimeout=8 root@192.168.50.5 \
  'docker ps --filter name=classanimal --format "{{.Status}}"; \
   ls -la /mnt/docker/classanimal/data/pet-garden.db 2>/dev/null | awk "{print \$5}"; \
   df -h /mnt/docker | tail -1 | awk "{print \$4}"' 2>/dev/null)
st=$(echo "$out" | sed -n 1p)
db=$(echo "$out" | sed -n 2p)
dfree=$(echo "$out" | sed -n 3p)
echo "$st" | grep -q "Up" && pass "容器 $st" || bad "容器状态: ${st:-ssh失败}"
[ -n "$db" ] && [ "$db" -ge 65536 ] 2>/dev/null && pass "数据卷存在 ($db bytes)" || bad "数据卷: ${db:-缺失}"
echo "  ℹ️  /mnt/docker 可用空间: ${dfree:-?}"

echo "== 4) iKuai DNAT 规则存活 =="
IKPW=$(ssh -o BatchMode=yes root@192.168.50.5 'cat /root/monitor/conf/ikuai_pass' 2>/dev/null | tr -d '[:space:]')
if [ -n "$IKPW" ]; then
  MD5=$(printf '%s' "$IKPW" | md5 -q)
  CK=$(mktemp)
  curl -k -s -m 10 -c "$CK" -H 'Content-Type: application/json' -H 'isajax: 1' \
    -d "{\"username\":\"admin\",\"passwd\":\"$MD5\",\"suffix\":\"\"}" \
    "https://192.168.50.1:8788/Action/login?__from=json" >/dev/null 2>&1
  curl -k -s -m 15 -b "$CK" -H 'Content-Type: application/json' -H 'isajax: 1' \
    -d '{"func_name":"dnat","action":"show","param":{"per_page":50,"cur_page":1}}' \
    "https://192.168.50.1:8788/Action/call?__from=json" 2>/dev/null > /tmp/ik_watchdog.json
  rm -f "$CK"
  for t in PM_pet PM_pet443; do
    if python3 -c "
import json,sys
d=json.load(open('/tmp/ik_watchdog.json'))
rows=d.get('results',{}).get('data',[])
r=[x for x in rows if x.get('tagname')=='$t']
sys.exit(0 if r and r[0].get('enabled')=='yes' else 1)
" 2>/dev/null; then pass "$t enabled=yes"
    else bad "$t 缺失或停用"; fi
  done
else
  bad "取不到 iKuai 密码（iStoreOS ssh?）"
fi

echo "== 5) 证书寿命巡检（pet. 443/9143，04:25 DNS-01 自动续签链）=="
# 权威视角 = iStoreOS 上 nginx 本端（443/9143 两个 server 块共用同一 fullchain.cer）
# 剩余 <21 天 = 04:25 续签链断了（续签阈值 30 天，21 天留满一周缓冲）；只巡检，不动 cron
certout=$(ssh -o BatchMode=yes -o ConnectTimeout=8 root@192.168.50.5 \
  'echo | openssl s_client -connect 127.0.0.1:443 -servername pet.19960311.xyz 2>/dev/null | openssl x509 -noout -enddate -fingerprint -sha256; \
   echo ---SEP9143---; \
   echo | openssl s_client -connect 127.0.0.1:9143 -servername pet.19960311.xyz 2>/dev/null | openssl x509 -noout -enddate -fingerprint -sha256' 2>/dev/null)
end443=$(echo "$certout" | sed -n '/^notAfter=/p' | head -1 | sed 's/^notAfter=//')
fp443=$(echo "$certout" | grep -i 'Fingerprint=' | head -1)
end9143=$(echo "$certout" | sed -n '/^---SEP9143---$/,$p' | sed -n '/^notAfter=/p' | head -1 | sed 's/^notAfter=//')
fp9143=$(echo "$certout" | sed -n '/^---SEP9143---$/,$p' | grep -i 'Fingerprint=' | head -1)
days=$(python3 -c "
from datetime import datetime, timezone
import time
try:
    e = datetime.strptime('''$end443''', '%b %d %H:%M:%S %Y %Z').replace(tzinfo=timezone.utc)
    print(int((e.timestamp() - time.time()) // 86400))
except Exception:
    print('')
" 2>/dev/null)
if [ -n "$days" ] && [ "$days" -ge 21 ] 2>/dev/null; then
  pass "pet. 证书 443 剩余 ${days} 天（≥21，04:25 续签链 OK）notAfter=$end443"
elif [ -n "$days" ]; then
  bad "pet. 证书 443 剩余 ${days} 天（<21，04:25 自动续签链断？）notAfter=$end443"
else
  bad "pet. 证书 443 notAfter 取不到: ${end443:-ssh/openssl 失败}"
fi
if [ -n "$fp443" ] && [ "$fp443" = "$fp9143" ]; then
  pass "9143 与 443 提供同一证书（sha256 指纹一致）"
else
  bad "9143/443 证书指纹不一致: 443=${fp443:-取不到} | 9143=${fp9143:-取不到}"
fi

echo "== 值守汇总: PASS=$ok FAIL=$fail =="
[ $fail -eq 0 ]
