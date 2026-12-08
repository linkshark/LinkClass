# ClassAnimal 部署 Runbook

> 版本：2026-12-03 11:10（9443 定稿 + M4）· 维护：deployer · 状态快照见 `docs/status-deploy.md`
> **外网正式地址：`https://pet.19960311.xyz:9443/pet-garden/`**（希沃/老师手机打开这个）
> 443 仅家庭局域网内可用（电信家宽封入站 80/443）· 教师密码 `banji2026`（§5.4）

---

## 0. 安全红线（1203 夜 Q-109 增补，先读这条再动手）

> 🔴 **本仓库禁止 `git push origin`**。origin=github.com/prompteric/class-pet-garden 是**公开**上游模板仓（匿名 ls-remote 可读），本地领先 48 提交且含明文凭据与学生姓名。已机械阻断：`remote.origin.pushurl` 指向无效域，push 必失败；解封锁的前置条件＝~~密码入 `deploy/.env`（✅ 12-04 已完成）~~ + **轮换当前密码** + 历史清洗评估完成（历史提交里仍有旧密码与姓名，未清洗前仍禁止 push）。"顺手 push 备份"= 生产凭据全网公开。
> 备份产物（db/inspect/compose 转储）只落服务器 `/mnt/docker/classanimal/backups/`；`docs/backups/` 已整体 gitignore 并移出跟踪。
> 12-04 演示后待办：① 密码迁 `.env`+`env_file:` ② 轮换教师密码并更新上手卡 ③ 再谈历史清洗。

## 1. 架构图

```
  希沃大屏 / 老师手机（校园网/4G，走真实公网）
        │  互联网（真实公网 IP 进入，非 hairpin）
        ▼
  DNSPod（19960311.xyz 的 NS）
   pet.19960311.xyz  ──CNAME──▶  19960311.xyz  ──A──▶  当前 WAN IP
        ▲                        ▲
        │ record id 2468284856   │ iKuai 内置 DDNS DD_2（dnspod.cn 通道，自动跟随 PPPoE 换 IP）
  双 WAN 电信（动态公网 IP）
        │
        ▼
  iKuai 路由器 192.168.50.1（周日 03:35 自动重启 → 服务靠 restart: unless-stopped 自恢复）
   ├─ DNAT PM_pet9443 : 9443 → 192.168.50.5:9143  （id=44，外网正式入口 2026-12-03）
   ├─ DNAT PM_pet443  : 443  → 192.168.50.5:443   （id=43，仅家宽可用——电信封入站 443）
   └─ DNAT PM_pet     : 5560 → 192.168.50.5:3002  （id=42，HTTP 冒烟口/调试）
        │
        ▼
  iStoreOS 192.168.50.5（PVE VM，nginx-ssl 手写配置 + Docker）
   ├─ nginx :9143 → conf.d/pet-9143.conf（server_name pet.19960311.xyz，SNI，
   │                LE 证书 /etc/ikuai-acme/pet.19960311.xyz/，WS 头+3600s，→ 127.0.0.1:3002）
   ├─ nginx :443  → conf.d/pet-443.conf（同构，仅家宽）+ default_server（AgentsAnywhere，未动）
   └─ Docker 容器 classanimal（/mnt/docker/classanimal，3002 单端口：
      Express API + socket.io WS + 静态 dist 同进程；SQLite 在 <项目根>/data/pet-garden.db）
```

访问入口：
- **正式（外网）：`https://pet.19960311.xyz:9443/pet-garden/`**
- 家宽内：`https://pet.19960311.xyz/pet-garden/`（443）或直连 `https://192.168.50.5:9143/pet-garden/`
- 冒烟/调试：`http://19960311.xyz:5560/`（HTTP 直通容器）

**为什么是 9443**：电信家宽在运营商侧封入站 80/443（2026-12-03 用户公司实测证实）。
选外部端口前三查（iKuai dnat 全表 / iStoreOS netstat / iKuai 管理口 8788）；已占：
8443=bark（PM_BARK_8443 + .5:8443 钉死）、8788=iKuai web、443/80=ISP 封。
完整标准模板（五条铁律）已固化在长期记忆 **#7499**，以后所有外发 HTTPS 服务照此配置。

---

## 2. iKuai API 操作手册（192.168.50.1:8788）

凭据：`/root/monitor/conf/ikuai_pass`（在 iStoreOS 上，明文密码）。
协议（4.0.x 实测）：登录 `POST /Action/login?__from=json` body
`{"username":"admin","passwd":"<md5(密码)小写hex>","suffix":""}` → 响应 cookie `sess_key`；
后续请求带 `Cookie: sess_key=...` + header `isajax: 1`，`POST /Action/call?__from=json`
body `{"func_name":"...","action":"...","param":{...}}`。

```sh
# 通用登录（Mac / iStoreOS 均可，iKuai 自签证书要 -k；只认 HTTPS，8788 走 http 会 400）
IKPW=$(ssh root@192.168.50.5 'cat /root/monitor/conf/ikuai_pass' | tr -d '[:space:]')
MD5=$(printf '%s' "$IKPW" | md5 -q)                       # Linux 用: md5sum | cut -d' ' -f1
curl -k -s -m 10 -c /tmp/ik.ck -H 'Content-Type: application/json' -H 'isajax: 1' \
  -d "{\"username\":\"admin\",\"passwd\":\"$MD5\",\"suffix\":\"\"}" \
  "https://192.168.50.1:8788/Action/login?__from=json"    # 成功: {"code":0,...,"Result":10000}

CALL(){ curl -k -s -m 15 -b /tmp/ik.ck -H 'Content-Type: application/json' -H 'isajax: 1' \
        -d "$1" "https://192.168.50.1:8788/Action/call?__from=json"; }

# 查 DNAT 全表（外层是 results.data）
CALL '{"func_name":"dnat","action":"show","param":{"per_page":50,"cur_page":1}}'
# 查 DDNS / WAN 状态
CALL '{"func_name":"ddns","action":"show","param":{}}'
CALL '{"func_name":"homepage","action":"show","param":{"TYPE":"wans_stat"}}'
```

**DNAT 行字段**（11 个）：`tagname`（主键，唯一，命名 `PM_<service>`，add 必填）、`id`、
`wan_port`、`lan_addr`、`lan_addr_int`（IP 点分序整数）、`lan_port`、`protocol`（`tcp`/`tcp+udp`）、
`interface`（`adsl1,adsl2`）、`enabled`（`yes`/`no`）、`comment`（**禁 `:` 和 `>`**，code 2005）、
`src_addr:{"custom":{},"object":{}}`。

```sh
# 加规则
CALL '{"func_name":"dnat","action":"add","param":{"tagname":"PM_xxx","wan_port":"9443","lan_addr":"192.168.50.5","lan_port":"9143","protocol":"tcp","interface":"adsl1,adsl2","comment":"classanimal","enabled":"yes","src_addr":{"custom":{},"object":{}}}}'
# 改规则（必须带 param.id，整行回显）
CALL '{"func_name":"dnat","action":"edit","param":{"id":44,...整行...}}'
# 删除
CALL '{"func_name":"dnat","action":"del","param":{"id":44}}'
```

**⚠️ DNAT 首条匹配生效**：同一 wan_port 已存在规则时再加第二条不生效（新规则排后面）——
改端口必须先 edit 旧规则或 del 后再 add。

**安全协议**：改前 `show` 全表存 JSON 快照 → 改 → 再 `show` 逐字段 diff + **真实公网视角**验证。
基线快照：`docs/backups/ik_dnat_before_20261202-1901.json`（20 条）、
`docs/backups/ik_ddns_before_20261202-1901.json`（3 条 DDNS）。

---

## 3. 发布机制（12h 冲刺）

- **gated auto-deploy**（lead 建 + 修，publisher 289c10f 起；quality2 持发布指挥权）：
  每 180s 检查 git HEAD + 运行时路径（src/server/public/assets/package*/vite/tsconfig 等）
  tracked 改动；tree clean 且 HEAD≠已部署 → 等 **docs/quality/APPROVED_COMMIT** 审批
  （quality 门禁）→ 发布 + 外网验证 + 写 deploy/.deployed-state。deploy/ 与 docs/ 改动不触发发布。
  **新发布器加固（289c10f/f4e5f54，别动脚本本体）**：find 显式清单打 tar（修 bsdtar 静默吃
  src/data 的 Q-101）+ tgz md5 双校验 + 解包哨兵 + 内容指纹断言（素材 PNG Content-Type +
  bundle grep 新 id）+ **镜像 ID 比对守卫**（build 后比对镜像 ID 是否真变了，防假发布）。
  手工门禁模式：`echo <commit-hash> > docs/quality/APPROVED_COMMIT` 即触发该版本发布。
- **🔴 红字警告（Q-103/Q-104 未修复前）**：任何人不得把 **≥ 0584ca5** 的 hash 写进
  `docs/quality/APPROVED_COMMIT`——写了会**每 180s 重建容器**。
- **发布窗口纪律**：watcher 发布中（日志无 `DEPLOYED`/`FAILED` 收尾行时）**禁止** git commit /
  docker 命令（竞态）。
- deployer 职责：流水线维护、异常热修、值守体检、DB 清理/备份、文档。
- 脚本：`deploy/scripts/sync-and-deploy.sh [备注]`（验证段 9443 主检，443 标注仅家宽）、
  `deploy/scripts/watchdog-check.sh`（12 项体检，含 pet. 证书寿命巡检：443 剩余 <21 天=FAIL + 9143/443 指纹一致性）。

## 4. 发布时间线（简表，详见 docs/status-deploy.md）

| 时间 (CST) | 版本 | 要点 |
|-----------|------|------|
| 12-02 20:48 | 首版 | 链路建成：DNS CNAME/LE 证书/DNAT/nginx/容器；外网 443 冒烟通 |
| 12-03 01:53 | M1 c278f01 | WebSocket 实时同步+大屏动效（/pet-garden/socket.io） |
| 12-03 02:58 | M2 | 图鉴 v2.0 数据层 + 快修 WIP（guest 只读等） |
| 12-03 03:58 | M3 | 素材批次 1-3a（54 只×8，208 张转透明底） |
| 12-03 05:12 | 34ec8e1 | 快修正式 + batch 3b + deploy 基建入库 |
| 12-03 10:49+ | 65c20b3/… | 素材 4-8 批（126/126 齐全）+ 发布审批门禁（42563b5） |
| 12-03 11:xx | 07f08d6a/97cb420 | **9443 链路 + TEACHER_PASSWORD=banji2026 生效**（quality2 门控发布） |

---

## 5. 日常运维

### 5.1 常用检查
```sh
# 一键值守体检（9443 主检 + 回归 + 容器 + 数据卷 + iKuai DNAT 存活）：
bash deploy/scripts/watchdog-check.sh

# 真实公网视角验证（家里 Mac 的 dig/curl 被 Tailscale 劫成 CGNAT 假路径，不可信）：
# 先从 iStoreOS 用 DoH 拿当前真实公网 IP：
WANIP=$(ssh root@192.168.50.5 'curl -s -m 8 "https://dns.alidns.com/resolve?name=19960311.xyz&type=A" | grep -oE "data\":\"[0-9.]+\"" | head -1 | cut -d\" -f4')
# 证书 SNI：
echo | openssl s_client -connect $WANIP:9443 -servername pet.19960311.xyz 2>/dev/null | openssl x509 -noout -subject -enddate
# 页面（--resolve 钉真实公网 IP，绕开本地 DNS 劫持）：
curl -sk --resolve pet.19960311.xyz:9443:$WANIP https://pet.19960311.xyz:9443/pet-garden/ | head -5
# WS 握手：
curl -sk --resolve pet.19960311.xyz:9443:$WANIP "https://pet.19960311.xyz:9443/pet-garden/socket.io/?EIO=4&transport=polling" | head -c 60

# iStoreOS 侧：
docker ps --filter name=classanimal
docker logs --tail 50 classanimal
docker stats --no-stream classanimal
netstat -tlnp | grep -E ":3002|:9143|:443"
```

### 5.2 更新应用（发布流水线，2026-12-04 起为**零停机蓝绿**）
```sh
cd /Users/shark/develop/ClassAnimal
bash deploy/scripts/sync-and-deploy.sh "这次改了什么"
# 只改配置/脚本/素材（镜像不变）时，构建守卫会拦"镜像未变"，显式放行：
ALLOW_SAME_IMAGE=1 bash deploy/scripts/sync-and-deploy.sh "仅配置变更"
```
流程与保障（实测 830 次请求 0 失败）：
1. 构建新镜像（旧容器照常服务，3002）；
2. `bg-start.sh` 在 **3003** 起 canary → `/api/health` + 应用页内容双检；
3. `bg-switch.sh` 重写 nginx upstream 的 ACTIVE 行并 `nginx reload`（graceful，在途请求/WS 不断）；
4. 跑外部验收（A0/B/C 共 12 项）；**失败自动 `bg-switch` 切回旧版本**（旧容器一直活着）；
5. 通过后 `bg-finalize.sh`：停旧容器 → compose 起常驻容器 → 上游切回 3002 → 撤 canary。
人工回滚（任何时刻）：`ssh openwrt 'cd /mnt/docker/classanimal && sh deploy/scripts/bg-switch.sh 3002 3003'`。
> 坑（已修）：主 `nginx.conf` 是**逐文件 include**，不是通配；`classanimal-upstream.conf` 必须在里面有一行
> include（脚本已幂等补），否则 `nginx -t` 报 host not found，且磁盘 conf 引用它会让 nginx 重启整体失败。

### 5.3 SQLite 备份（建议每周 + 大操作前）
```sh
ssh root@192.168.50.5
cd /mnt/docker/classanimal
# 在线热备（容器 node 里有 better-sqlite3，v12 API 用 {readonly:true}）：
docker exec classanimal node -e "
const D=require('/app/server/node_modules/better-sqlite3');
const db=new D('/data/pet-garden.db',{readonly:true});
db.backup('/data/backup-$(date +%F-%H%M).sqlite').then(()=>{console.log('backup ok');db.close();});
"
# 或应用层 JSON 备份：
curl -s http://127.0.0.1:3002/api/backup -o /tmp/classanimal-backup.json
```
恢复（二选一）：
- **界面恢复（推荐给老师）**：班级菜单 →「📥 从备份恢复」，选 JSON。服务端会先把当前数据写成
  `data/pre-restore-<时间>.json` 快照，再在一个事务里整体替换；中途失败自动回滚，不会留半个班。
  已下架宠物的引用会被降级为"未领养"，等级/经验夹到合法区间。
- **整库恢复（运维）**：`docker stop classanimal` → 覆盖 `data/pet-garden.db` → `docker start classanimal`。
  回滚误导入：把 `data/pre-restore-*.json` 走上面的界面恢复塞回去即可。

### 5.4 教师账号（2026-12-04 改造：密码不再进代码库）
- **教师模式密码：见 `deploy/.env` 的 `TEACHER_PASSWORD`**（该文件 gitignore，不入库不上传；
  卡片上印的字样即当前值，轮换后需重印卡片）
- 实现：`server/routes/auth.js` 只认环境变量 `TEACHER_PASSWORD`；**缺失直接 503**（旧的
  `teacher123` 弱默认已删除，不许回退）。compose 用 `${TEACHER_PASSWORD:?...}` 插值，
  自动读同目录 `deploy/.env`；模板见 `deploy/.env.example`
- 换密码：改 `deploy/.env` → 发布（或 `docker compose -f deploy/docker-compose.yml up -d`）
  → 旧 token 仍有效 30 天
- 教师登录返回 HMAC token（30 天有效）；游客 token 只读（写操作 403 guest_readonly）

### 5.4b 接口安全（2026-12-05 code review 增补）
- **教师密码限流**：同一客户端 10 分钟内连续输错 8 次会被临时锁定（返回 429）。计数在内存里，
  `docker restart classanimal` 即清零。来源 IP 取 nginx 的 `X-Real-IP`（已开 `trust proxy`）。
- **CORS 收紧**：只放行本机/内网来源；同源页面不受影响。跨站脚本无法带凭证调用接口。
- **权限校验**：所有写接口、分享链接、光荣榜、覆盖度统计都按 `user_id` 校验资源归属（多账号时不会串数据）。
- **数据一致性**：加分/撤销/导入均包在 SQLite 事务里，记录、总分、经验等级、徽章同生共死。
- 安全响应头已加：`X-Content-Type-Options` / `X-Frame-Options` / `Referrer-Policy`，并关闭 `x-powered-by`。

### 5.4c 安全基线（2026-12-07 黑盒测试整改后）
| 项 | 现状 |
|---|---|
| 自助注册 | **默认关闭**（`ALLOW_REGISTER=1` 才开）；限流 5 次/小时 + 保留字（admin/root/teacher/guest…） |
| 登录 | IP 20 次/10 分钟 + 账号 8 次/10 分钟；教师密码 8 次/10 分钟 |
| 规则 | 内置规则全局只读；自定义规则带 `user_id`，只能看/删自己的 |
| 评价 | `points` 必须是非零整数且 \|points\|≤100；reason/category 必填限长 |
| 宠物 | 只接受 catalog 里存在的 id |
| 文本 | 姓名 1-20、学号 1-20、班级名 1-30、规则名 1-20，导入单次≤200 |
| API 404 | 未命中路径返回 JSON 404（不再被 SPA 回退吞成 200 HTML） |
| CSV | 公式注入防护（`= + - @` 开头前置单引号） |
| 响应头 | CSP / HSTS / Permissions-Policy / nosniff / SAMEORIGIN / no-referrer |
| 分享链接 | token 20 分钟 300 次限流（防枚举）；7 天过期、可撤销 |

### 5.4d 使用行为自检（排障用）
- 前端自动上报：JS 错误、Promise 未捕获、慢请求（>1.5s）、WS 连接/断开、页面加载耗时、关键功能使用（加分/撤销/换宠/周报/覆盖/视图切换）
- 落库 `usage_events`（保留 30 天，可后台一键清理），**只存本机，不外发**
- 后台「🩺 系统健康」页：错误数/慢请求/断线统计、每日使用量、错误明细、慢接口 TOP、功能使用排行、加载性能
- 排障入口：`docker logs classanimal | grep -E "\[ERROR\]|\[WARN\]"`（结构化 JSON 行）

### 5.5 证书
- 自动续期：cron 每天 04:25 跑 `renew-pet-cert.sh`（阈值 30 天，平时无声，换证/失败推 bark）。
  日志 `/tmp/pet-cert-cron.log`。手动强制：`sh /root/monitor/renew-pet-cert.sh --force`
- ⚠️ 别动 `/etc/ikuai-acme/19960311.xyz/`（apex 主证书）和 `monitor.19960311.xyz/`。

### 5.6 iKuai 重启计划（现状：已停用，勿再写"每周日自动重启"）
- iKuai 里曾有重启计划 **RST_1（每周日 03:35）**，已于 **2026-12-01 停用**（"未启用"）。
  项目文档里旧的"周日 03:35 自动重启"描述是停用前的陈旧信息，以此条为准。
- 剩余唯一"意外重启"源：iKuai 的 DPI/IM 库自动升级（升级后自行重启，多在深夜）。
- 容器 `restart: unless-stopped`，任何重启后都能自恢复；`deploy/scripts/watchdog-check.sh`
  的 12 项体检（含证书寿命巡检）仍可随时手工跑，用于重启后确认：
  `ssh openwrt 'sh /mnt/docker/classanimal/deploy/scripts/watchdog-check.sh'`

### 5.7 回滚（按侵入性从大到小）
```sh
# 撤容器：docker compose -f deploy/docker-compose.yml down（数据留 data/，先 tar 归档）
# 撤 nginx 9143：rm /etc/nginx/conf.d/pet-9143.conf + 删 nginx.conf include 行 → nginx -t && /etc/init.d/nginx reload
# 撤 iKuai DNAT：CALL '{"func_name":"dnat","action":"del","param":{"id":44}}'（9443）
#                 id=43（443）、id=42（5560）同理
# 撤 DNSPod CNAME：Record.Remove record_id=2468284856（DoH 验证 pet. 应 NXDOMAIN）
# 撤证书续期：删 cron 04:25 行 + /root/monitor/renew-pet-cert.sh
```

---

## 6. 已知坑（全量清单）

1. **电信家宽封入站 80/443**（运营商侧合规策略）：hairpin 全绿是假象（家里 Mac curl 流量不出
   iKuai 就回环）。外网端口用 9443；**验证必须真实公网 IP + DoH 解析 + 正确 SNI 视角**
   （openssl s_client -servername / curl --resolve）。家里 Mac 的 dig/curl 直接走域名会被
   Tailscale 分域劫持到 198.18.x CGNAT（返回 400 device token 错），全不可信。
2. **选外部端口前三查**：iKuai dnat 表 wan_port 全表 / iStoreOS netstat -tln / iKuai 管理口。
   已占：8443=bark（PM_BARK_8443 + .5:8443 钉死）、8788=iKuai web、443/80=ISP 封。
3. **iKuai DNAT 首条匹配**：同 wan_port 已存在规则时新加的第二条不生效（曾撞 PM_BARK_8443，
   用户看到"不安全"= iKuai 管理口证书在应答）。
4. **nginx.conf 是显式 include 列表**（非 conf.d 通配）：加站点必须两步（写 conf.d + nginx.conf
   加 include 行）再 nginx -t && reload。
5. iKuai DNAT add 必带 tagname；comment 禁 `:` `>`；edit 必须带 param.id 整行回显；无 enable/disable action。
6. DNSPod API：POST only；`record_line=默认`（%E9%BB%98%E8%AE%A4）+ `domain_id=98772515`；偶发 10004 重试。
7. iKuai 新增 DDNS 条目首同步可能取 Tailscale CGNAT IP 卡"失败"（本架构用 CNAME 规避）。
8. better-sqlite3：Node20+arm64 无预编译（builder 阶段编译）；v12 API `new D(path,{readonly:true})`。
9. iStoreOS 无 python3；node 在 docker 容器里用（better-sqlite3 做 DB 运维）。
10. Mac bsdtar 的 --exclude 语义与 GNU tar 不同（Q-101：曾把 deploy/ 关键文件排除出 tar，
    导致 compose 改动不上线）；发布器修复见 git log 289c10f。
11. compose 卷相对路径以 compose 文件目录（deploy/）为基准（`../data` = 项目根 data/）。
12. scp 传 HTML 会保留 600 权限 → nginx worker 读不了 403；传完 chmod 644。
13. `docker compose up -d` 同 image tag 换 digest 不一定重建容器（env/配置变了才会）；
    确认生效看 `docker inspect .Created` / `.Config.Env`。
14. iKuai API 只认 HTTPS 8788（http 400）；登录 cookie 会话制（per-request 凭据 1008）。

**长期记忆 #7499 = 家网 HTTPS 外发标准配置模板（五条铁律）**：以后所有外发 HTTPS 服务照此配置。
