# syntax=docker/dockerfile:1
# =============================================================================
# ClassAnimal 生产镜像 —— 单容器、单端口 3002，同进程提供：
#   静态前端(dist, base=/pet-garden/) + REST API + WebSocket
#
# 构建（在仓库根目录执行）：
#   本机 arm64 验证:  docker build -f deploy/Dockerfile -t classanimal:latest .
#   家服 x86_64 交叉构建:
#     docker buildx build --platform linux/amd64 \
#       -f deploy/Dockerfile -t classanimal:latest --load .
#   （better-sqlite3 在 builder 阶段编译/取预编译，运行时镜像保持 slim）
#
# 数据：SQLite 通过 /data 卷持久化（entrypoint.sh 负责桥接到 server/ 内路径，
#       兼容 db.js 是否支持 DB_PATH 环境变量两种状态）。
# =============================================================================

# ---- Stage 1: 前端构建（Vue3 + Vite + Tailwind，产物 dist/，base=/pet-garden/）----
FROM node:20-slim AS frontend
WORKDIR /app
COPY package.json package-lock.json ./
# 注：core-dev 若把 package-lock.json 与 package.json 重新同步（npm install），
# 可改回 npm ci 获得可复现构建；当前上游 lockfile 缺 esbuild@0.27.7 导致 npm ci 报 EUSAGE
RUN npm install --no-audit --no-fund
COPY index.html vite.config.ts tsconfig.json tsconfig.node.json \
     postcss.config.js tailwind.config.js ./
COPY src ./src
COPY public ./public
# 教训(Q-101 12-03)：src/data/pets.ts 里 import '../../assets/pets/catalog.json'，
# 前端构建阶段缺这个 JSON 镜像永远构建失败；只 COPY 需要的 JSON，图片仍走 public/
COPY assets/pets/catalog.json ./assets/pets/catalog.json
RUN npm run build

# ---- Stage 2: 后端依赖（better-sqlite3 原生模块：优先预编译，缺则编译）----
FROM node:20-slim AS server-builder
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm install --omit=dev --no-audit --no-fund

# ---- Stage 3: 运行时 ----
FROM node:20-slim AS runtime
ENV TZ=Asia/Shanghai \
    NODE_ENV=production \
    PORT=3002 \
    DB_PATH=/data/pet-garden.db
WORKDIR /app
COPY --from=server-builder /app/server/node_modules ./server/node_modules
COPY server ./server
COPY assets/pets/catalog.json ./assets/pets/catalog.json
COPY --from=frontend /app/dist ./dist
COPY deploy/entrypoint.sh ./entrypoint.sh
RUN chmod +x ./entrypoint.sh
VOLUME ["/data"]
EXPOSE 3002
ENTRYPOINT ["./entrypoint.sh"]
CMD ["node", "server/index.js"]
