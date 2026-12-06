import { DEFAULT_WEBHOOK_SECRET_HEADER } from "../config.js";

export interface WechatDmEvent {
  event: "wechat.dm";
  messageId: string;
  fromUserId: string;
  text: string;
  contextToken: string;
  timestamp: number;
}

export interface WebhookForwarderOptions {
  url: string;
  secret: string;
  headerName?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class WebhookForwarder {
  constructor(private readonly options: WebhookForwarderOptions) {
    if (!options.url) throw new Error("GROKBOT_WEBHOOK_URL is required");
    if (!options.secret) throw new Error("GROKBOT_WEBHOOK_SECRET is required");
  }

  async forward(event: WechatDmEvent): Promise<void> {
    const headerName = this.options.headerName?.trim() || DEFAULT_WEBHOOK_SECRET_HEADER;
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const response = await fetchImpl(this.options.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [headerName]: this.options.secret,
      },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 15_000),
    });
    if (!response.ok) {
      throw new Error(`Grok Bot webhook returned HTTP ${response.status}`);
    }
  }
}
