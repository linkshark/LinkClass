# status-deploy.md — 部署状态（deployer 维护）

> 最后更新：2026-12-03 12:10（Asia/Shanghai）· **M4 完成 ✅**
> **外网正式地址：`https://pet.19960311.xyz:9443/pet-garden/`**（443 仅家宽可用——电信封入站 80/443）
> 教师密码：**banji2026**（线上已生效，teacher123 已失效）
> 线上 = 5845126（11:20 GATE-10 PASS，quality2 门控发布；容器 11:17 重建，TEACHER_PASSWORD env 确认在）
> 发布指挥权：quality2 门控（APPROVED_COMMIT），deployer 不做发布窗口内的 git/docker 操作。

## M4 交付（12-03 12:00 前）
1. ✅ DB 快照：better-sqlite3 在线 .backup → /mnt/docker/classanimal/backups/db-snapshot-1203.sqlite（102KB，清库前）
2. ✅ 生产清库：删 QA R2 空态班(6人)+QA M1 门禁班(1人)（级联 evaluation_records 11 条/students 7 人）；
   保留 **二年级1班(40人)** + **QA R2 流程测试班(3人，作演示班)**；删前删后 count 均已验证
3. ✅ 备份三件套（服务器 /mnt/docker/classanimal/backups/ + 仓库 docs/backups/ 各一份）：
   db-clean-1203.sqlite（清库后）/ docker-compose-1203.yml / docker-inspect-classanimal-1203.json
4. ✅ runbook 定稿：9443 主链 + 新发布器用法（find 清单/哨兵/镜像 ID 守卫）+ 红字警告
   （Q-103/Q-104 修复前不得把 ≥0584ca5 写进 APPROVED_COMMIT）+ 14 条坑清单（含 #7499 五条铁律引用）
5. ✅ docs/quickstart-teacher.md（M5 用）：9443 URL + banji2026 + 三步演示流程
6. ✅ TEACHER_PASSWORD 验证：banji2026→200 / teacher123→401（LAN 实测，M4 硬项过）
7. ✅ 9443 真实公网视角复验：--resolve 钉 WAN IP 183.159.124.105，app 200"班级宠物园"+ WS sid +
   证书 CN=pet.19960311.xyz（2027-03-02 到期）

## 当前值守
- auto-deploy（gated）：deploy/.deployed-state=5845126；等 quality 审批流
- iKuai 周日重启体检定时：12-06 03:38（job **bash-c9f936ed86f9414f**，12-03 17:22 由 deployer2 重新 arm——前 job bash-0bc0869332b44746（14:48 arm）在 session 空闲 ~2.25h 后从 registry 消失；脚本已升级 **12 项**：新增证书寿命巡检（pet. 443 剩余 <21 天=FAIL，notAfter=Mar 2 10:49:45 2027 GMT 当前 89 天；9143/443 sha256 指纹一致性）；失败 120s 自动重试 ×10（窗口至 ~04:11，仍 FAIL 则 exit 1）。自测 12/12 全绿（12-03 17:15））
- 已知缺陷跟进：Q-103/Q-104（lead 修）——修复前别批 ≥0584ca5 的 commit
- 发布面定性（12-03 lead 实测，deployer2 记录）：
  - **路由器 public/pets 127 vs Mac 77**：差 50 项（caihongshuimu/dazi-*×8/guang-*×9 等 + `_backup_white` 目录）= 126 只旧图鉴时代残留，已确认基线；07:05 发布后由 sync 脚本 `rm -rf public/pets assets/pets` + Q-112 守卫（tar 内须有 `./public/pets/unicorn/lv1.png`，Mac 侧已验证存在）收敛为 77=77，无需额外动作
  - **`_backup_white` 不是备份，是同步副本**：路由器 public/pets/_backup_white 的 208 个 PNG 与 Mac 端 assets/pets/_backup_white_src 的 208 个文件逐名 diff 一致（白底源图）；Mac 端是正主且每次同步随 tar 恢复到服务器 assets/pets/_backup_white_src → 07:05 的 rm -rf public/pets 清掉它=无损，不用先移走
- 发布后卫生轮（deployer 待办，不阻塞 07:05）：docs/quality/__pycache__/ 归置（gitignore 或删除，质量线 QC 副产物）+ APPROVED_COMMIT 的 git-tracked 状态处理（12-03 发现 tracked 且历史上有真 hash 提交，与"应保持 none/不入仓"铁律矛盾，处置方式待 lead 定）

## 发布时间线（简表，详情见 deploy/logs/auto-deploy.log + git log）
| 时间 (CST) | 版本 | 要点 |
|-----------|------|------|
| 12-03 11:20 | 5845126 | GATE-10 PASS：Q-101 假发布根治（Dockerfile 补 COPY catalog.json + 镜像 ID 守卫）+ 素材 4-8 批 126/126 + **9443 外网主链** + **banji2026 生效** |
| 12-03 05:12 | 34ec8e1 | 快修正式（6 项+Auth 重构+onResync）+ batch 3b + deploy 基建入库 |
| 12-03 03:58 | M3 | 素材 1-3a（54 只×8，208 张转透明底）+ 快修 WIP |
| 12-03 02:58 | M2 | 图鉴 v2.0 数据层 + 快修 WIP（guest 只读） |
| 12-03 01:53 | M1 c278f01 | WebSocket 实时同步 + 大屏动效 |
| 12-02 20:48 | 首版 | 链路建成（DNS CNAME/LE 证书/DNAT/nginx/容器） |

## 发布时间线明细（附录）

| 时间 (CST) | 版本 | 内容 | 验证 |
|-----------|------|------|------|
| 12-03 05:17 | **34ec8e1**（auto-deploy） | fdbfde8 6 项快修+Auth 教师模式重构+onResync 全量重同步（**快修正式 commit**）+ 2ee87f7 素材批次 3b 光之巨人 12×8（累计 58 只）+ deploy 基建入库（34ec8e1） | 6/6 全绿（auto-deploy 日志）✅ |
| 12-03 03:58 | M3（deployer 手动） | 83c43cf 素材批次 1+2+3a（54 只×8 阶段，含上游 208 张白底→透明底）+ 快修 WIP（未 commit 版） | 6/6 全绿 + 素材生产实测（gungun/qilin 等新图 200、shiba 四角 alpha=0 透明底生效）✅ |
| 12-03 03:38 | 值守 | iKuai 03:35 定时重启后体检 | 10/10 全绿：外网 443/5560 通、4 回归服务 200、容器 Up 未受影响、数据卷完整、PM_pet/PM_pet443 enabled ✅ |
| 12-03 02:58 | M2（deployer 手动） | 97fafd2 图鉴 v2.0 数据层（catalog.json 126 只 7 系列+命名进化链+素材管线）+ 快修 WIP（guest 只读/班级访问控制/JSON 错误处理） | 7/7 全绿 + guest 只读生产实测（写 403 guest_readonly、读 200）✅ |
| 12-03 01:53 | M1（deployer 手动） | c278f01 **WebSocket 实时同步+大屏动效**（socket.io 4.8.4 挂 /pet-garden/socket.io、realtime.js 广播、useRealtime 断线重同步、StudentCard 粒度重渲+飘字粒子+8-bit 音效、Transition 卡死修复、task-10 撤回 exp 重算、task-14 撤回 studentId） | 8/8 全绿（含 WS 握手 0{"sid":...}）✅ |
| 12-02 20:48 | 首版 | 20:37 工作区快照（= 5e26957 前身：生产单端口静态托管 /pet-garden、PORT/DB_PATH 环境变量、guest token、settings 表、40 人 seed） | 外网 443/5560 全 200、health ok、容器 restart 实测自恢复 ✅ |

**M1 质量门禁：07:13 已关（PASS-with-1-open，open=Q-008 WS 重连，task-25 跟进）；6 项快修生产验证通过。**


## 基础设施落点（12-02 建成，全量细节见 runbook）
| 系统 | 落点 | 回滚 |
|------|------|------|
| DNSPod | CNAME pet→19960311.xyz（record id 2468284856，跟随 apex 零维护） | Record.Remove 2468284856 |
| iKuai | DNAT PM_pet id=42（5560→.5:3002）/ PM_pet443 id=43（443→.5:443）；基线 docs/backups/ik_dnat_before_20261202-1901.json | dnat del 42/43 |
| 证书 | /etc/ikuai-acme/pet.19960311.xyz/（LE DNS-01，2027-03-02 到期）+ renew-pet-cert.sh cron 04:25 | 删 cron 行+脚本 |
| nginx | conf.d/pet-443.conf（SNI 分流，443 default_server 未动，WS 头+3600s+502 占位页 /www/pet-502.html）+ nginx.conf 一行 include（备份 /root/backup-nginx-conf-*） | 删文件+include 行+reload |
| 容器 | /mnt/docker/classanimal（代码+deploy/）· 数据 /mnt/docker/classanimal/data/pet-garden.db | compose down（数据留 data/） |
| 教师密码 | compose env **TEACHER_PASSWORD=banji2026**（runbook §5.4；12-03 11:20 起线上生效，实测 banji2026→200 / teacher123→401） | 改 env 重发布 |



## 历史备注
- 12-02 20:15 用户确认部署目标 = iStoreOS 192.168.50.5（旧家服 shark 192.168.50.7 DOWN 出局）
- task-3 任务板状态：8 步基础设施全部完成；WS 端到端验证已随 M1 通过（c278f01 上线即 8/8）
