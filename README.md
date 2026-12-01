# grokbot-wechat-bridge

Personal WeChat 1:1 bridge between Tencent's official iLink Bot API and a Grok Bot webhook routine. Built for a China one-person company that wants an assistant on a Mac Mini or a small VPS, running all day, without an OpenClaw runtime.

Node.js 22.13 or newer. TypeScript. ESM. MIT License.

[简体中文](README.zh-CN.md)

```mermaid
flowchart LR
  User["WeChat user<br/>1:1 DM"] <--> ILink["Tencent iLink API<br/>ilinkai.weixin.qq.com"]
  ILink <--> Bridge["grokbot-wechat-bridge<br/>long-poll + POST /send"]
  Bridge <--> Grok["Grok Bot<br/>Webhook Routine"]
```

A direct message arrives through `POST /ilink/bot/getupdates`. The bridge forwards it to your Grok Bot routine. The routine answers with `POST /send`. The bridge turns that reply into plain text and delivers it with `POST /ilink/bot/sendmessage`, carrying the conversation `context_token`.

## Disclaimer

This is for a personal 1:1 AI assistant: the WeChat account that scans the QR code, and the user ids you explicitly allow.

It is not for mass DMs, marketing blasts, group spam, or any automation whose point is to message people who did not just write to you. The allowlist and rate limits are part of the product, not optional extras.

WeChat's terms may restrict automated use of an account. Scanning the QR binds whatever account you scan with. Prefer a secondary account you control if losing the account would hurt your business. You are responsible for how you use it. This project is not affiliated with Tencent or xAI, and it is not legal advice.

Login here is self-bind only: the account that scans the QR is the owner. The separate real-name "other owner" CGI from openclaw-weixin is not implemented.

## What it does

- Terminal QR login (`bot_type=3`) and `get_qrcode_status` long-polling, including `scaned_but_redirect`
- Always-on `getupdates` loop with exponential backoff, cursor checkpoints, and a clean `SIGINT` / `SIGTERM` shutdown
- Bounded message-id dedupe, and a persistent `from_user_id -> context_token` map so replies stay valid
- Webhook forward of 1:1 text DMs only. Group chats and the bot's own messages are ignored
- Loopback `GET /health` and `POST /send`, bearer token checked with `crypto.timingSafeEqual`
- Binder-only allowlist by default, plus a sliding window on inbound forwards and outbound sends
- Markdown cleaned to readable WeChat plain text, then split on paragraph and sentence boundaries (default 1800 code points)

## Five-minute quickstart

Requires Node.js `>= 22.13`.

```bash
git clone https://github.com/AiSAM-Coach/Bridge-to-Wchat.git
cd Bridge-to-Wchat
bash scripts/setup.sh
```

`setup.sh` writes `.env` (mode `600`) and `data/` (mode `700`). It generates `BRIDGE_TOKEN` with `openssl rand -hex 32` and does not print it. If `.env` already exists, it is left alone.

Edit `.env` and set:

- `GROKBOT_WEBHOOK_URL` — your Grok Bot Webhook Routine
- `GROKBOT_WEBHOOK_SECRET` — the same secret the routine expects

Then:

```bash
npm install
npm run login
npm run build
npm start
```

`npm run login` prints a QR code. Scan it in WeChat and confirm on the phone. The session is saved to `./data/state.json` (mode `600`): `bot_token`, `account_id`, `owner_user_id` when iLink returns it, `base_url`, and `sync_cursor`. The token is not printed.

Check the listener:

```bash
curl -sS http://127.0.0.1:8787/health
```

Reply as the bot (the cached `context_token` is used when you omit it):

```bash
curl -sS http://127.0.0.1:8787/send \
  -H "Authorization: Bearer $BRIDGE_TOKEN" \
  -H "content-type: application/json" \
  -d '{"toUserId":"<owner user id>","text":"Hello from the bridge"}'
```

Copy [`grokbot-skill/SKILL.md`](grokbot-skill/SKILL.md) into the Grok Bot that owns the routine. That file is the 60-second setup for the webhook and the reply helper.

### Docker Compose

Log in on the host first so `./data/state.json` exists, then:

```bash
docker compose up -d --build
docker compose ps
```

The container runs as the image's `node` user (uid 1000). Compose sets `BRIDGE_HOST=0.0.0.0` inside the container and publishes `127.0.0.1:8787` on the host. The `./data` volume is persistent and `restart: unless-stopped` brings it back after a reboot.

If the container cannot write the volume:

```bash
mkdir -p data
chmod 700 data
sudo chown 1000:1000 data
```

### Mac Mini, always on

A Mac Mini on a desk is a normal host for this. Install Node 22 with Homebrew (Apple Silicon: `/opt/homebrew/bin/node`), not a shell-only nvm path that disappears at login.

```bash
npm install
npm run build
# edit deploy/com.aisam.grokbot-wechat-bridge.plist so the node and install paths match this machine
cp -R . /usr/local/lib/grokbot-wechat-bridge
cp deploy/com.aisam.grokbot-wechat-bridge.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.aisam.grokbot-wechat-bridge.plist
```

The job is `RunAtLoad` and `KeepAlive`. Logs go to `data/bridge.log` and `data/bridge.err.log`. The process reads `.env` from its working directory. `launchd` does not expand `~`.

Stop it with:

```bash
launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.aisam.grokbot-wechat-bridge.plist
```

### Linux VPS with PM2

```bash
npm install
npm run build
npx pm2 start ecosystem.config.cjs
npx pm2 save
```

`ecosystem.config.cjs` does not contain secrets. The process loads `.env` from the project directory. Put the VPS behind a firewall and leave `BRIDGE_HOST` on `127.0.0.1` unless the Grok Bot reaches it through a private interface.

## China OPC / Mac Mini notes

- `https://ilinkai.weixin.qq.com` is a Tencent endpoint. From a mainland office or home line it is a normal HTTPS call. You do not need a proxy for iLink itself.
- The Grok Bot routine may sit outside mainland China. The bridge makes the outbound call. The Mac Mini needs stable outbound HTTPS, working DNS, and a clock synced with NTP. QR expiry and the long poll are time-sensitive.
- Keep `POST /send` on loopback. If the bot runs on another machine, use Tailscale or an equivalent private network. Publishing port 8787 on a public address is how a leaked `BRIDGE_TOKEN` becomes a way to message your WeChat.
- `state.json` is the bot session. Back it up like a password, and do not commit it. `data/` is gitignored.
- After a power cut, `launchd` KeepAlive or Docker `unless-stopped` is what makes it 24/7. The cursor in `state.json` is what stops a restart from replaying the same DMs.
- iLink `ret` / `errcode` `-14` pauses polling for one hour (`SESSION_PAUSE_MS`). That matches the documented client behavior for a bad session.

## Configuration

See [`.env.example`](.env.example). Empty `ALLOWED_USER_IDS` means binder-only: only `owner_user_id` from the QR login may DM the bot or be targeted by `/send`. A comma-separated list is the entire allowlist. Include the owner in that list if they should still be able to talk to the assistant.

| Variable | Default | Role |
| --- | --- | --- |
| `ILINK_API_BASE_URL` | `https://ilinkai.weixin.qq.com` | QR login host. After confirm, `state.json` `base_url` is used for later calls. |
| `ILINK_CHANNEL_VERSION` | `3.0.0/grokbot-wechat-bridge-0.1.0` | First three numbers are the openclaw-weixin generation iLink recognizes. The suffix names this bridge. |
| `ILINK_BOT_AGENT` | `GrokBotWechatBridge/0.1.0` | Observability token inside `base_info`. Not a credential. |
| `ILINK_ROUTE_TAG` | empty | Optional `SKRouteTag`. Also sent as `_cradle_hostname=g<tag>`. |
| `GROKBOT_WEBHOOK_URL` | | Routine URL. HTTPS, or HTTP on localhost only. |
| `GROKBOT_WEBHOOK_SECRET` | | Value of the sender header. |
| `GROKBOT_WEBHOOK_SECRET_HEADER` | `X-Webhook-Secret` | Header name. |
| `BRIDGE_HOST` / `BRIDGE_PORT` | `127.0.0.1` / `8787` | Reply listener. |
| `BRIDGE_TOKEN` | | `Authorization: Bearer` for `POST /send`. |
| `ALLOWED_USER_IDS` | empty | Binder-only when empty. |
| `STATE_PATH` | `./data/state.json` | Session file. |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Sliding window. |
| `RATE_LIMIT_MAX_INBOUND` | `20` | Forwards per user per window. |
| `RATE_LIMIT_MAX_OUTBOUND` | `12` | `/send` calls per user per window. |
| `MESSAGE_CHUNK_CHARS` | `1800` | Max Unicode code points per WeChat bubble. |

`GET /health` is unauthenticated and returns `{"ok":true,"service":"grokbot-wechat-bridge"}`. It exposes no tokens and no user ids. `POST /send` is authenticated.

`POST /send` body: `{ "toUserId": "...", "text": "...", "contextToken": "..." }`. `contextToken` is optional when one is already cached for that user.

Webhook body:

```json
{
  "event": "wechat.dm",
  "messageId": "123",
  "fromUserId": "wxid",
  "text": "hello",
  "contextToken": "ctx",
  "timestamp": 1700000000000
}
```

## Wire format

The client follows [Tencent/openclaw-weixin `docs/protocol.md`](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol.md):

- `Content-Type: application/json`, `AuthorizationType: ilink_bot_token`, `Authorization: Bearer <bot_token>` on authenticated calls
- `X-WECHAT-UIN`: base64 of the decimal form of a random uint32, a new value per POST
- `iLink-App-Id: bot` and `iLink-App-ClientVersion` as the decimal of `0x00MMNNPP`
- QR `POST /ilink/bot/get_bot_qrcode?bot_type=3` sends `local_token_list` and does not send `Authorization` or `base_info`
- QR status is a GET. It does not send `Authorization`, `AuthorizationType`, or `X-WECHAT-UIN`. Timeouts count as `wait`. The server status for "scanned" is spelled `scaned`
- `getupdates` sends `get_updates_buf`. A client timeout returns an empty page and keeps the cursor. A non-empty `get_updates_buf` is the only cursor that is saved
- `sendmessage` sends `message_type: 2`, `message_state: 2`, a text item, and `context_token`

Message ids wider than `2^53-1` are parsed as strings so they do not lose precision.

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
```

CI on push and pull request runs those four commands on Node 22. See [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

The bridge runs without the OpenClaw process. Runtime dependencies are Node's built-in `fetch`, `node:http`, and `node:crypto`, plus `qrcode-terminal` for the login QR. `typescript`, `tsx`, and `vitest` are dev-only.

## Attribution

Protocol and client behavior are based on [Tencent/openclaw-weixin](https://github.com/Tencent/openclaw-weixin) (`docs/protocol.md`), MIT License, Copyright (C) 2026 Tencent. This repository reimplements that wire format. It does not ship the OpenClaw runtime. See [NOTICE](NOTICE).

Prior art for a personal WeChat iLink bot client starts with that project. If you are already running OpenClaw, use the official plugin. This bridge is for a Grok Bot webhook and a long-lived Mac Mini or VPS.

## License

[MIT](LICENSE) — Copyright (c) 2026 AiSAM-Coach.
