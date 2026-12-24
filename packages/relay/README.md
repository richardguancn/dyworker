# `@dyworker/relay`

DYWorker 桌面端与原生 iOS App 之间的极简无状态 WebSocket 服务中继。

- **零第三方依赖**：纯 Node.js（`>=22.18`）原生 `http` + `crypto` 实现。
- **零明文、零数据库**：仅负责主机在线登记、6 位一次性配对码交换（5 分钟过期）和端到端加密信封（X25519 + AES-256-GCM）转发。
- **安全与防滥用**：内置防暴力猜码锁定（同 IP 失败 5 次锁定 5 分钟）、单 IP / 总连接上限（超限 HTTP 429）、单主机配对码生成频率限制、单连接消息限速、僵死连接自动回收（90s）与可选准入令牌鉴权（HTTP 401）。
- **旁挂部署**：可独立运行并挂载到安全监管平台（`dyw_safetysupervisionplatform`）Nginx 的 `/api/v1/dyworker/relay` 路径下，不占用 Flask/Gunicorn 业务线程池。

## 本地启动

```bash
npm run dev:relay
# 默认监听 0.0.0.0:4320
# WebSocket: ws://127.0.0.1:4320/api/v1/dyworker/relay
# Health:    http://127.0.0.1:4320/api/v1/dyworker/relay/health
```

## 常用参数与环境变量

| 环境变量 | CLI 参数 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `DYWORKER_RELAY_HOST` | `--host` | `0.0.0.0` | 监听地址（Nginx 同机建议设为 `127.0.0.1`） |
| `DYWORKER_RELAY_PORT` | `--port` | `4320` | 监听端口 |
| `DYWORKER_RELAY_TRUST_PROXY` | `--trust-proxy` | `0` | 反代部署时设为 `1`，从 `X-Real-IP` / `X-Forwarded-For` 读取真实客户端 IP |
| `DYWORKER_RELAY_JWKS_URL` | `--jwks-url` | 空（不启用） | **推荐（方案 C）**：safety IAM JWKS 地址（如 `https://域名/oauth2/jwks`），启用后仅接受 `Authorization: Bearer <RS256 JWT>` 请求头并禁用 URL `?token=` |
| `DYWORKER_RELAY_JWT_ISSUER` | `--jwt-issuer` | 空 | 期望的 JWT `iss` 签发方地址 |
| `DYWORKER_RELAY_JWT_ALLOWED_AUDS` | `--jwt-allowed-auds` | 空 | 允许接入的 `client_id` 列表（逗号分隔），防其他应用 token 蹭用 |
| `DYWORKER_RELAY_JWT_APP_ID` | `--jwt-app-id` | 空 | 允许接入的 `app_id` 列表（逗号分隔） |
| `DYWORKER_RELAY_ACCESS_TOKEN` | `--access-token` | 空（不启用） | 兼容旧模式的静态接入令牌（启用 JWKS 后无需再配） |
| `DYWORKER_RELAY_MAX_CONNS` | `--max-conns` | `5000` | 单进程总并发连接上限 |
| `DYWORKER_RELAY_MAX_CONNS_PER_IP` | `--max-conns-per-ip` | `60` | 单 IP 最大并发连接数 |

## 旁挂到 safety 平台

1. 参考 [dyworker-relay.service](deploy/dyworker-relay.service) 配置 systemd 守护进程常驻：
   ```bash
   sudo cp packages/relay/deploy/dyworker-relay.service /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now dyworker-relay
   ```
2. 将 [safety-nginx-relay.conf](deploy/safety-nginx-relay.conf) 的 `location` 片段合入现有 HTTPS server 块并 `nginx -s reload`。
3. 探活接口 `/api/v1/dyworker/relay/health` 返回在线主机数、在线手机数、总连接数、运行时长及限流统计，可直接接入监控告警。

## 发版注入默认中继地址（零配置体验）

- **桌面端**：设置环境变量 `DYWORKER_DEFAULT_RELAY_URL=wss://你的safety域名/api/v1/dyworker/relay`（或在 `settings.json` 中配置了运营服务地址 `telemetry.serviceUrl` 时自动推导同源地址）。
- **iOS 端**：在 `apps/ios/DYWorkerMobile/App/Info.plist` 的 `DYWorkerDefaultRelayURL` 填入同一地址，App 默认即使用官方中继，用户只需点击「扫描桌面端二维码」即可配对。
