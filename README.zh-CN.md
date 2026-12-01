# grokbot-wechat-bridge

把腾讯官方 iLink Bot API 上的微信 1:1 私聊，接到 Grok Bot 的 Webhook Routine。给中国一人公司用：一台 Mac Mini 或一台小 VPS，全天开着，不依赖 OpenClaw 运行时。

需要 Node.js 22.13 或更高版本。TypeScript，ESM，MIT 许可证。

[English](README.md)

```mermaid
flowchart LR
  User["微信用户<br/>1:1 私聊"] <--> ILink["腾讯 iLink API<br/>ilinkai.weixin.qq.com"]
  ILink <--> Bridge["grokbot-wechat-bridge<br/>长轮询 + POST /send"]
  Bridge <--> Grok["Grok Bot<br/>Webhook Routine"]
```

私聊经 `POST /ilink/bot/getupdates` 进来，桥把它转发给你的 Grok Bot Routine。Routine 再用 `POST /send` 回答。桥把回复收成微信能读的纯文本，带着这轮对话的 `context_token`，调用 `POST /ilink/bot/sendmessage` 发出去。

## 使用边界

这是个人 1:1 助手：扫码的那个微信号，加上你明确写进允许名单的用户。

不是群发，不是营销，不是去联系没有先给你发消息的人。允许名单和频率限制是功能的一部分。

微信的用户协议可能限制账号自动化。扫哪一个号，绑的就是哪一个号。如果这个号丢了对生意有影响，请用你自己控制的小号。怎么使用由你负责。本项目与腾讯、xAI 没有隶属关系，也不是法律意见。

这里的登录是「自己绑定」：扫码的微信号就是主人。openclaw-weixin 里另一套实名「绑定其他人」的 CGI 没有实现。

## 它会做什么

- 终端二维码登录（`bot_type=3`），长轮询 `get_qrcode_status`，包括 `scaned_but_redirect`
- 常驻 `getupdates`，指数退避，游标落盘，`SIGINT` / `SIGTERM` 时干净退出
- 有上限的消息 ID 去重，以及持久的 `from_user_id -> context_token`，回复始终带上有效的 `context_token`
- 只转发 1:1 文字私聊。群消息和机器人自己的消息直接丢掉
- 默认只监听本机的 `GET /health` 和 `POST /send`，Bearer 令牌用 `crypto.timingSafeEqual` 比较
- 默认只允许扫码的主人。入站转发和出站发送各自有滑动窗口
- Markdown 收成可读纯文本，再按段落和句子切开（默认 1800 个码位）

## 五分钟跑起来

需要 Node.js `>= 22.13`。

```bash
git clone https://github.com/AiSAM-Coach/Bridge-to-Wchat.git
cd Bridge-to-Wchat
bash scripts/setup.sh
```

`setup.sh` 会写出权限为 `600` 的 `.env`，以及权限为 `700` 的 `data/`。`BRIDGE_TOKEN` 用 `openssl rand -hex 32` 生成，不会打印出来。已经有 `.env` 时不会覆盖。

然后在 `.env` 里填上：

- `GROKBOT_WEBHOOK_URL`：你的 Grok Bot Webhook Routine 地址
- `GROKBOT_WEBHOOK_SECRET`：Routine 用来校验的同一个密钥

接着：

```bash
npm install
npm run login
npm run build
npm start
```

`npm run login` 会在终端显示二维码。用微信扫码并在手机上确认。会话写到 `./data/state.json`（权限 `600`），里面有 `bot_token`、`account_id`、iLink 返回时的 `owner_user_id`、`base_url` 和 `sync_cursor`。令牌不会打到终端上。

检查监听：

```bash
curl -sS http://127.0.0.1:8787/health
```

代替机器人回一条（省略 `contextToken` 时会用缓存的那一枚）：

```bash
curl -sS http://127.0.0.1:8787/send \
  -H "Authorization: Bearer $BRIDGE_TOKEN" \
  -H "content-type: application/json" \
  -d '{"toUserId":"<主人用户 id>","text":"桥接已接通"}'
```

把 [`grokbot-skill/SKILL.md`](grokbot-skill/SKILL.md) 交给拥有这条 Routine 的 Grok Bot。那份文件就是 Webhook 和回复助手的 60 秒配置说明。

### Docker Compose

先在宿主机登录，让 `./data/state.json` 落盘，然后：

```bash
docker compose up -d --build
docker compose ps
```

容器以镜像里的 `node` 用户运行（uid 1000）。Compose 在容器内把 `BRIDGE_HOST` 设为 `0.0.0.0`，在宿主机上只把 `127.0.0.1:8787` 公布出去。`./data` 是持久卷，`restart: unless-stopped` 会在重启后拉起来。

如果容器写不了卷：

```bash
mkdir -p data
chmod 700 data
sudo chown 1000:1000 data
```

### Mac Mini 全天开机

桌子上的 Mac Mini 就是这套东西的典型主机。用 Homebrew 装 Node 22（Apple Silicon 一般是 `/opt/homebrew/bin/node`）。不要用只在登录 shell 里才有的 nvm 路径。

```bash
npm install
npm run build
# 按这台机器改 deploy/com.aisam.grokbot-wechat-bridge.plist 里的 node 路径和安装目录
cp -R . /usr/local/lib/grokbot-wechat-bridge
cp deploy/com.aisam.grokbot-wechat-bridge.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.aisam.grokbot-wechat-bridge.plist
```

这个任务 `RunAtLoad` 且 `KeepAlive`。日志在 `data/bridge.log` 和 `data/bridge.err.log`。进程从工作目录读 `.env`。`launchd` 不会展开 `~`。

停掉：

```bash
launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.aisam.grokbot-wechat-bridge.plist
```

### Linux VPS 上的 PM2

```bash
npm install
npm run build
npx pm2 start ecosystem.config.cjs
npx pm2 save
```

`ecosystem.config.cjs` 里没有密钥。进程从项目目录加载 `.env`。VPS 上请把防火墙收紧，`BRIDGE_HOST` 保持 `127.0.0.1`，除非 Grok Bot 走的是内网网卡。

## 国内一人公司 / Mac Mini

- `https://ilinkai.weixin.qq.com` 是腾讯的地址。办公室或家里的网络直接 HTTPS 访问即可，iLink 本身不需要额外代理。
- Grok Bot 的 Routine 可能在境外。桥是主动往外发请求的一方。Mac Mini 需要稳定的出站 HTTPS、可用的 DNS，以及和 NTP 对齐的时钟。二维码过期和长轮询都吃时间。
- `POST /send` 留在本机。机器人若在另一台机器上，用 Tailscale 或同类内网。把 8787 暴露到公网，等于一枚泄露的 `BRIDGE_TOKEN` 就能替你发微信。
- `state.json` 就是登录会话。按密码来备份，不要提交。`data/` 已在 `.gitignore` 里。
- 断电之后，靠 launchd 的 KeepAlive 或 Docker 的 `unless-stopped` 才能算 24 小时在线。`state.json` 里的游标用来避免重启后把同一条私聊再推一遍。
- iLink 返回 `ret` 或 `errcode` 为 `-14` 时，轮询会暂停一小时（`SESSION_PAUSE_MS`）。这是文档里的客户端行为：会话不可用时不要紧着重试。

## 配置

完整模板见 [`.env.example`](.env.example)。`ALLOWED_USER_IDS` 为空时，只有扫码登录得到的 `owner_user_id` 可以给机器人发私聊，也只有这个人可以被 `/send` 回复。写成逗号分隔的名单之后，名单就是全部允许的人。主人如果还要说话，也要写进名单。

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `ILINK_API_BASE_URL` | `https://ilinkai.weixin.qq.com` | 二维码登录的主机。确认之后，后续调用用 `state.json` 里的 `base_url`。 |
| `ILINK_CHANNEL_VERSION` | `3.0.0/grokbot-wechat-bridge-0.1.0` | 前三个数字是 iLink 认得的 openclaw-weixin 世代，后缀标明这座桥。 |
| `ILINK_BOT_AGENT` | `GrokBotWechatBridge/0.1.0` | 写在 `base_info` 里的观测名，不是凭证。 |
| `ILINK_ROUTE_TAG` | 空 | 可选的 `SKRouteTag`，同时作为 `_cradle_hostname=g<tag>`。 |
| `GROKBOT_WEBHOOK_URL` | | Routine 地址。必须是 HTTPS，仅本机可用 HTTP。 |
| `GROKBOT_WEBHOOK_SECRET` | | 请求头里的密钥。 |
| `GROKBOT_WEBHOOK_SECRET_HEADER` | `X-Webhook-Secret` | 请求头名字。 |
| `BRIDGE_HOST` / `BRIDGE_PORT` | `127.0.0.1` / `8787` | 回复监听。 |
| `BRIDGE_TOKEN` | | `POST /send` 的 `Authorization: Bearer`。 |
| `ALLOWED_USER_IDS` | 空 | 空表示仅主人。 |
| `STATE_PATH` | `./data/state.json` | 会话文件。 |
| `RATE_LIMIT_WINDOW_MS` | `60000` | 滑动窗口。 |
| `RATE_LIMIT_MAX_INBOUND` | `20` | 每个用户每个窗口内的转发次数。 |
| `RATE_LIMIT_MAX_OUTBOUND` | `12` | 每个用户每个窗口内的 `/send` 次数。 |
| `MESSAGE_CHUNK_CHARS` | `1800` | 每条微信气泡的最大码位数。 |

`GET /health` 不需要令牌，只返回 `{"ok":true,"service":"grokbot-wechat-bridge"}`，没有令牌，也没有用户 id。`POST /send` 需要认证。

`POST /send` 的正文：`{ "toUserId": "...", "text": "...", "contextToken": "..." }`。该用户已经有缓存时，`contextToken` 可以不传。

Webhook 正文：

```json
{
  "event": "wechat.dm",
  "messageId": "123",
  "fromUserId": "wxid",
  "text": "你好",
  "contextToken": "ctx",
  "timestamp": 1700000000000
}
```

## 线上格式

客户端遵循 [Tencent/openclaw-weixin 的 `docs/protocol.md`](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol.md)：

- 已登录的调用带 `Content-Type: application/json`、`AuthorizationType: ilink_bot_token`、`Authorization: Bearer <bot_token>`
- `X-WECHAT-UIN`：随机 uint32 的十进制字符串再做 base64，每个 POST 换一个新值
- `iLink-App-Id: bot`，`iLink-App-ClientVersion` 是 `0x00MMNNPP` 的十进制
- 二维码 `POST /ilink/bot/get_bot_qrcode?bot_type=3` 只带 `local_token_list`，不带 `Authorization`，也不带 `base_info`
- 扫码状态是 GET，不带 `Authorization`、`AuthorizationType`、`X-WECHAT-UIN`。超时当成 `wait`。服务端把「已扫描」拼成 `scaned`
- `getupdates` 提交 `get_updates_buf`。客户端超时就当空页，游标不动。只有非空的 `get_updates_buf` 才会被保存
- `sendmessage` 使用 `message_type: 2`、`message_state: 2`、一条文本，以及 `context_token`

超过 `2^53-1` 的消息 ID 会按字符串解析，避免精度丢失。

## 开发

```bash
npm install
npm run typecheck
npm test
npm run build
```

推送和 Pull Request 上的 CI 会在 Node 22 上跑这四步。见 [`.github/workflows/ci.yml`](.github/workflows/ci.yml)。

不依赖 OpenClaw 进程。运行时只用 Node 自带的 `fetch`、`node:http`、`node:crypto`，外加登录二维码用的 `qrcode-terminal`。`typescript`、`tsx`、`vitest` 只在开发时使用。

## 归属

协议和客户端行为来自 [Tencent/openclaw-weixin](https://github.com/Tencent/openclaw-weixin) 的 `docs/protocol.md`，MIT 许可证，Copyright (C) 2026 Tencent。本仓库按该线上格式重新实现，不携带 OpenClaw 运行时。详见 [NOTICE](NOTICE)。

个人微信 iLink 机器人的先前实现，从那个项目开始。如果你已经在跑 OpenClaw，请用官方插件。这座桥是给 Grok Bot Webhook，以及一台长期开着的 Mac Mini 或 VPS 用的。

## 许可证

[MIT](LICENSE) — Copyright (c) 2026 AiSAM-Coach。
