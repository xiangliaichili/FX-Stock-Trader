# F/X PROTOCOL 云端服务镜像
# 基于 Node 20 Alpine，better-sqlite3 需要原生构建，故安装 python3/make/g++ 工具链。
FROM node:20-alpine

WORKDIR /app

# 先装依赖清单，利用 Docker 层缓存
COPY package*.json ./
RUN apk add --no-cache python3 make g++ \
  && npm install --omit=dev

# 拷贝全部服务端代码（含 .env 由运行环境挂载或注入，不要 COPY .env）
COPY . .

# 数据卷挂在 /app/data，便于持久化
VOLUME ["/app/data"]

EXPOSE 3000

CMD ["node", "server.js"]
