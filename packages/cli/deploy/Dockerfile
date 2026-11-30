FROM node:22-slim

RUN apt-get update && apt-get install -y --no-install-recommends python3 git && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --legacy-peer-deps
COPY bin ./bin
COPY dist ./dist

ENV DYWORKER_HOME=/data/dyworker
RUN mkdir -p /data/dyworker /workspace
WORKDIR /workspace

EXPOSE 4318
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4318/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["node", "/app/bin/dyw.mjs"]
CMD ["serve", "--host", "0.0.0.0", "--port", "4318", "--scheduler"]
