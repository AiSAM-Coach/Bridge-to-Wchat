# Security

This bridge holds a WeChat bot token and a webhook secret on disk. Treat `data/state.json` and `.env` like passwords.

## What this project enforces

- `data/state.json` is written with mode `0600`. The directory is mode `0700`.
- `POST /send` requires `Authorization: Bearer <BRIDGE_TOKEN>`. The compare hashes both values and uses `crypto.timingSafeEqual`, so a different length does not throw or match.
- Default bind address is `127.0.0.1`. Docker Compose publishes that port on the host loopback only.
- Empty `ALLOWED_USER_IDS` means only the WeChat user who scanned the QR code can message the bot or be targeted by `/send`. Everyone else is dropped or rejected with 403.
- Inbound forwards and outbound sends have separate sliding-window limits.
- Logs redact `Bearer` tokens and common secret assignments. Do not add logs of message bodies, QR payloads, or `bot_token`.

## Reporting

If you find a vulnerability, open a private report to the maintainers. Do not include live `bot_token`, `BRIDGE_TOKEN`, or webhook secrets in the report. A redacted request and the affected file is enough.

## Out of scope

Mass messaging, marketing blasts, and attempts to evade the allowlist or rate limit are not bugs. They are misuse. See the disclaimer in `README.md`.
