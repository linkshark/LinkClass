#!/bin/sh
# =============================================================================
# ClassAnimal 容器入口：把 SQLite 数据文件桥接到 /data 卷（宿主机稳定盘）。
#
# 兼容上游 server/db.js 的两种状态：
#   1) 已支持 DB_PATH 环境变量 —— 直接生效；
#   2) 尚未支持（硬编码 join(__dirname,'pet-garden.db')）—— 用软链桥接，
#      容器代码零改动即可把数据落在 /data 卷上。
# 无论哪种，容器重建后数据都在卷里，不丢。
# =============================================================================
set -e

DB_PATH="${DB_PATH:-/data/pet-garden.db}"
APPDB=/app/server/pet-garden.db

mkdir -p "$(dirname "$DB_PATH")"

if [ -L "$APPDB" ]; then
    # 已是指向卷的软链：校验指向
    if [ "$(readlink "$APPDB")" != "$DB_PATH" ]; then
        ln -sfn "$DB_PATH" "$APPDB"
    fi
elif [ -f "$APPDB" ]; then
    # 镜像层里带了 db 文件（例如上游把空库提交进了 git）
    if [ -s "$DB_PATH" ]; then
        # 卷里已有数据：以卷为准
        rm -f "$APPDB"
    else
        # 卷是空的：把镜像里的初始库迁移进卷
        mv "$APPDB" "$DB_PATH"
    fi
    ln -s "$DB_PATH" "$APPDB"
else
    # 全新部署：直接软链，SQLite 首次写入时通过软链在卷里创建文件
    ln -s "$DB_PATH" "$APPDB"
fi

echo "[entrypoint] DB at $DB_PATH (via $APPDB)"
exec "$@"
