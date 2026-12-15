FROM node:22-slim

RUN apt-get update && apt-get install -y --no-install-recommends python3 git && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --legacy-peer-deps
COPY bin ./bin
COPY dist ./dist

ENV DYWORKER_HOME=/data/dyworker
RUN install -d -m 0700 -o node -g node /data/dyworker /workspace
USER node
WORKDIR /workspace

# 默认只建立出站渠道连接，不对外发布可执行任务的 HTTP API。
ENTRYPOINT ["node", "/app/bin/dyw.mjs"]
CMD ["channel", "run"]
