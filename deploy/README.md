# 部署说明

三种跑法，按需要选：

## 1. 本地开发

```bash
npm install
npm run dev          # 前端 3001
npm run server       # 后端 3002
# 或一条命令： npm run start
```

前端开发服务器会把 `/pet-garden/api` 与 `/pet-garden/socket.io` 代理到 3002。

## 2. Docker（推荐，单端口）

```bash
cp deploy/.env.example deploy/.env      # 填 TEACHER_PASSWORD
docker compose -f deploy/docker-compose.yml up -d --build
```

打开 `http://<host>:3002/pet-garden/`。数据落在宿主机 `./data/pet-garden.db`。

## 3. 反向代理 + HTTPS

容器只监听 3002，建议前面挂 nginx / Caddy / Traefik 做 443 与证书。
把域名反代到 `http://127.0.0.1:3002` 即可，注意两件事：

```nginx
location /pet-garden/socket.io/ {
    proxy_pass http://127.0.0.1:3002;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_read_timeout 3600s;
}
```

1. **WebSocket** 必须带上 `Upgrade`/`Connection` 头，否则大屏实时同步不工作；
2. 访问地址要带 `/pet-garden/` 前缀（构建 base，可自行改 `vite.config.ts`）。

## 备份

SQLite 单文件，热备一条命令：

```bash
docker exec linkclass node -e "
const D=require('/app/server/node_modules/better-sqlite3');
new D('/data/pet-garden.db',{readonly:true}).backup('/data/backup.db').then(()=>process.exit(0))"
docker cp linkclass:/data/backup.db ./backup-$(date +%F).db
```

或直接用系统里的「后台 → 系统设置 → 导出备份（JSON）」。

## 环境变量

| 变量 | 说明 |
|---|---|
| `TEACHER_PASSWORD` | 教师模式密码，**必填**（缺失则启动失败） |
| `PORT` | 监听端口，默认 3002 |
| `DB_PATH` | SQLite 路径，默认 `/data/pet-garden.db` |
| `ALLOW_REGISTER` | 设 `1` 才开放自助注册（默认关闭） |
| `TZ` | 时区，默认 `Asia/Shanghai` |
