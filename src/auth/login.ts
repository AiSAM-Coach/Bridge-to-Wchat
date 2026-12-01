import type { IlinkClient } from "../ilink/client.js";
import { redirectBaseUrl } from "../ilink/client.js";
import type { Logger } from "../logger.js";
import { silentLogger } from "../logger.js";
import type { StateStore } from "../state.js";
import { abortableSleep, isAbortError } from "../utils/sleep.js";

export type LoginStatus = "confirmed" | "already_bound" | "expired" | "timeout" | "failed";

export interface QrLoginResult {
  status: LoginStatus;
  message: string;
  accountId?: string;
  ownerUserId?: string;
  baseUrl?: string;
}

export interface QrLoginOptions {
  client: IlinkClient;
  state: StateStore;
  displayQr?: (content: string) => Promise<void> | void;
  readLine?: (prompt: string) => Promise<string>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  signal?: AbortSignal;
  log?: Logger;
  localTokens?: readonly string[];
  botType?: string;
}

const MAX_QR_REFRESH_COUNT = 3;

export function statusNeedsVerifyCode(status: string): boolean {
  return status.includes("need_verifycode");
}

/**
 * Self-bind QR login. Polls get_qrcode_status until confirmed, expired, or timeout.
 * `scaned_but_redirect` moves later polls to `https://<redirect_host>`.
 */
export async function runQrLogin(options: QrLoginOptions): Promise<QrLoginResult> {
  const log = options.log ?? silentLogger;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => abortableSleep(ms, options.signal));
  const timeoutMs = options.timeoutMs ?? 480_000;
  const botType = options.botType ?? "3";
  const deadline = now() + timeoutMs;
  let pollingBase = options.client.baseUrl;
  let pendingVerifyCode: string | undefined;
  let qrRefreshCount = 1;
  let sawScan = false;

  let qr = await options.client.getBotQrCode({
    botType,
    localTokens: options.localTokens,
  });
  await showQr(options, qr.qrcode_img_content);

  while (now() < deadline) {
    if (options.signal?.aborted) {
      return { status: "failed", message: "Login cancelled. 登录已取消。" };
    }
    let response;
    try {
      response = await options.client.getQrCodeStatus({
        qrcode: qr.qrcode,
        baseUrl: pollingBase,
        ...(pendingVerifyCode ? { verifyCode: pendingVerifyCode } : {}),
        signal: options.signal,
      });
    } catch (err) {
      if (options.signal?.aborted || isAbortError(err)) {
        return { status: "failed", message: "Login cancelled. 登录已取消。" };
      }
      throw err;
    }

    if (statusNeedsVerifyCode(response.status)) {
      if (!options.readLine) {
        return {
          status: "failed",
          message: "WeChat asked for the on-screen digits, but this login has no input. 微信要求输入手机上的数字。",
        };
      }
      const prompt = pendingVerifyCode
        ? "Those digits did not match. Enter the new digits shown on your phone: "
        : "Enter the digits shown on your phone to continue: ";
      pendingVerifyCode = (await options.readLine(prompt)).trim();
      continue;
    }

    switch (response.status) {
      case "wait":
        break;
      case "scaned":
        pendingVerifyCode = undefined;
        if (!sawScan) {
          log.info("QR scanned, waiting for confirmation");
          sawScan = true;
        }
        break;
      case "scaned_but_redirect": {
        const next = redirectBaseUrl(response.redirect_host);
        if (next) {
          pollingBase = next;
          log.info("QR status redirected to a new iLink host");
        } else {
          log.warn("scaned_but_redirect without a usable redirect_host");
        }
        break;
      }
      case "expired":
      case "verify_code_blocked": {
        qrRefreshCount += 1;
        pendingVerifyCode = undefined;
        if (qrRefreshCount > MAX_QR_REFRESH_COUNT) {
          return {
            status: "expired",
            message: "The QR code expired too many times. Start login again. 二维码多次失效，请重新登录。",
          };
        }
        log.info(`Refreshing QR code (${qrRefreshCount}/${MAX_QR_REFRESH_COUNT})`);
        try {
          qr = await options.client.getBotQrCode({
            botType,
            localTokens: options.localTokens,
          });
        } catch (err) {
          return {
            status: "failed",
            message: `Could not refresh the QR code. ${err instanceof Error ? err.message : ""}`.trim(),
          };
        }
        sawScan = false;
        await showQr(options, qr.qrcode_img_content);
        break;
      }
      case "binded_redirect":
        return {
          status: "already_bound",
          message: "This bot is already bound. Existing local credentials were left unchanged. 已绑定，未覆盖本地凭证。",
        };
      case "confirmed": {
        if (!response.bot_token || !response.ilink_bot_id) {
          return {
            status: "failed",
            message: "Login was confirmed but bot_token or ilink_bot_id was missing.",
          };
        }
        const baseUrl = response.baseurl?.trim() || pollingBase;
        const ownerUserId = response.ilink_user_id?.trim() || undefined;
        await options.state.update((state) => {
          state.bot_token = response.bot_token;
          state.account_id = response.ilink_bot_id;
          if (ownerUserId) state.owner_user_id = ownerUserId;
          else delete state.owner_user_id;
          state.base_url = baseUrl;
          state.sync_cursor = "";
          state.context_tokens = {};
          state.recent_message_ids = [];
        });
        log.info(`Login confirmed account_id=${response.ilink_bot_id}`);
        return {
          status: "confirmed",
          message: "WeChat account bound. Session saved. 已绑定微信，会话已保存。",
          accountId: response.ilink_bot_id,
          ...(ownerUserId ? { ownerUserId } : {}),
          baseUrl,
        };
      }
      default:
        log.warn(`Unknown QR status: ${response.status}`);
        break;
    }

    await sleep(1_000);
  }

  return { status: "timeout", message: "Login timed out. Run npm run login again. 登录超时，请重试。" };
}

async function showQr(options: QrLoginOptions, content: string): Promise<void> {
  if (options.displayQr) {
    await options.displayQr(content);
    return;
  }
  const loaded = (await import("qrcode-terminal")) as {
    generate?: (text: string, options?: { small?: boolean }) => void;
    default?: { generate?: (text: string, options?: { small?: boolean }) => void };
  };
  const generate = loaded.generate ?? loaded.default?.generate;
  process.stdout.write("Scan with WeChat to bind this personal assistant.\n使用微信扫描二维码，绑定个人助手。\n\n");
  if (generate) generate(content, { small: true });
  process.stdout.write(`\n${content}\n`);
}
