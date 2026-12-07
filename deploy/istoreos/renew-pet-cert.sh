#!/bin/sh
# =============================================================================
# 续签 pet.19960311.xyz（ClassAnimal 班级管理平台）的 LE 证书（DNS-01 / DNSPod），
# 并热加载主机层 nginx（/etc/nginx/nginx.conf 主实例，443）。
#
#   sh /root/monitor/renew-pet-cert.sh            # 剩余 > 30 天就什么都不做
#   sh /root/monitor/renew-pet-cert.sh --force    # 强制续签
#
# 说明（与 renew-monitor-cert.sh 同套路，2026-12-02 新建）：
#   · 复用 /etc/ikuai-acme 下同一个 LE 账户 + account.conf 里已存的 DNSPod 凭据。
#   · 只签 pet. 这一个域（独立证书文件 /etc/ikuai-acme/pet.19960311.xyz/），
#     不动 apex/www 主证书（bark、AgentsAnywhere、55181 都在用）和 monitor. 证书。
#   · 挂进 /etc/crontabs/root 每天 04:25 跑一次（monitor 是 04:17，主域是 04:20）。
#   · 换证/失败才推 bark，平时无声。
# =============================================================================
set -eu

AC=/etc/ikuai-acme
DOM=pet.19960311.xyz
D=$AC/$DOM
DAYS=30
FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

log() { printf '%s %s\n' "$(date '+%F %T')" "$*"; }

notify() {
    K=$(cat /root/monitor/conf/bark_key 2>/dev/null || true)
    [ -n "$K" ] || return 0
    curl -sk -m 12 -G "https://192.168.50.5:8443/$K" \
        --data-urlencode "title=$1" \
        --data-urlencode "body=$2" \
        --data-urlencode "group=home-monitor" \
        --data-urlencode "level=timeSensitive" \
        --data-urlencode "url=https://pet.19960311.xyz/pet-garden/" \
        >/dev/null 2>&1 || true
    return 0
}

[ -s "$D/fullchain.cer" ] || { log "!! $D/fullchain.cer 不存在（先手工签发一次）"; exit 1; }
[ -x "$AC/acme.sh" ] || { log "!! 找不到 $AC/acme.sh"; exit 1; }

# --- 剩余天数（BusyBox date 不认 openssl 日期格式，自己换算）
END=$(openssl x509 -in "$D/fullchain.cer" -noout -enddate 2>/dev/null | cut -d= -f2-)
E_MON=$(printf '%s' "$END" | awk '{print $1}')
E_DAY=$(printf '%s' "$END" | awk '{print $2}')
E_YR=$(printf '%s' "$END" | awk '{print $4}')
MON_NUM=$(case "$E_MON" in
  Jan) echo 1;; Feb) echo 2;; Mar) echo 3;; Apr) echo 4;; May) echo 5;; Jun) echo 6;;
  Jul) echo 7;; Aug) echo 8;; Sep) echo 9;; Oct) echo 10;; Nov) echo 11;; Dec) echo 12;;
  *) echo 0;; esac)
EXP=$(date -d "$(printf '%04d-%02d-%02d' "$E_YR" "$MON_NUM" "$E_DAY")" +%s 2>/dev/null || echo 0)
LEFT=$(( (EXP - $(date +%s)) / 86400 ))
log "当前证书：$END（剩余约 ${LEFT} 天）"

if [ "$FORCE" -eq 0 ] && [ "$LEFT" -gt "$DAYS" ]; then
    log "离到期还有 ${LEFT} 天（阈值 ${DAYS} 天），不动。"
    exit 0
fi

ID=$(sed -n "s/^SAVED_DP_Id='\{0,1\}\([0-9]*\).*/\1/p" "$AC/account.conf")
KEY=$(sed -n "s/^SAVED_DP_Key='\{0,1\}\([a-z0-9]*\).*/\1/p" "$AC/account.conf")
[ -n "$ID" ] && [ -n "$KEY" ] || { log "!! account.conf 里没有 DNSPod 凭据"; exit 1; }
log "用 account.conf 里的 DNSPod 凭据发起续签（令牌不外泄）"

umask 077
DP_Id=$ID DP_Key=$KEY sh "$AC/acme.sh" --issue --home "$AC" --server letsencrypt \
  --dns dns_dp --dnssleep 60 --keylength 2048 -d "$DOM" >/tmp/pet-cert-renew.log 2>&1 || {
    log "!! 续签失败，老证书继续在用；详情 /tmp/pet-cert-renew.log"
    sed -e "s/$KEY/<hidden>/g" -e "s/$ID/<id>/g" /tmp/pet-cert-renew.log | tail -6 | sed 's/^/  /'
    notify "ClassAnimal 证书续签失败" "pet.19960311.xyz 还剩约 ${LEFT} 天，acme 报错，老证书仍在服务。详情看 /tmp/pet-cert-renew.log"
    exit 1
}
unset ID KEY

NEWEND=$(openssl x509 -in "$D/fullchain.cer" -noout -enddate 2>/dev/null | cut -d= -f2-)
log "新证书：$NEWEND"
chmod 600 "$D"/*.cer "$D"/*.key 2>/dev/null || true
chmod 700 "$AC"; chmod 600 "$AC"/account.conf

# --- 热加载主机层 nginx（nginx -t 不过就保持老配置）
if nginx -t >/dev/null 2>&1; then
    /etc/init.d/nginx reload 2>&1 | sed 's/^/  /' || log "!! nginx 重载失败，请手工检查"
else
    log "!! nginx -t 未通过，保持老配置不重载"
fi
Served=$(echo | openssl s_client -connect 127.0.0.1:443 -servername "$DOM" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null)
log "线上正在提供的证书：${Served:-取不到}"
notify "ClassAnimal 证书已续签" "pet.19960311.xyz 新证书 ${NEWEND}；nginx 已热加载。线上现提供：${Served:-取不到}"
log "完成。"
