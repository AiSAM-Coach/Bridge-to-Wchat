/** Wire types for the Tencent iLink Bot HTTP API. Field names match the protocol. */

export interface BaseInfo {
  channel_version: string;
  bot_agent?: string;
}

export interface QrCodeResponse {
  qrcode: string;
  qrcode_img_content: string;
}

/**
 * `scaned` is the server's spelling.
 * `wait` is the pending state. Timeouts and network errors are treated as `wait`.
 */
export type QrStatus =
  | "wait"
  | "scaned"
  | "confirmed"
  | "expired"
  | "scaned_but_redirect"
  | "need_verifycode"
  | "confirmed_but_need_verifycode"
  | "verify_code_blocked"
  | "binded_redirect"
  | (string & {});

export interface QrStatusResponse {
  status: QrStatus;
  bot_token?: string;
  ilink_bot_id?: string;
  baseurl?: string;
  ilink_user_id?: string;
  redirect_host?: string;
}

export interface GetUpdatesRequest {
  get_updates_buf: string;
  base_info: BaseInfo;
}

export interface TextItem {
  text?: string;
}

export interface MessageItem {
  type?: number;
  text_item?: TextItem;
  create_time_ms?: number;
  update_time_ms?: number;
  is_completed?: boolean;
  msg_id?: string;
}

export interface WeixinMessage {
  seq?: number;
  message_id?: string;
  from_user_id?: string;
  to_user_id?: string;
  client_id?: string;
  create_time_ms?: number;
  update_time_ms?: number;
  session_id?: string;
  group_id?: string;
  /** 1 user, 2 bot. */
  message_type?: number;
  /** 0 new, 1 generating, 2 finished. */
  message_state?: number;
  item_list?: MessageItem[];
  context_token?: string;
  run_id?: string;
}

export interface GetUpdatesResponse {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  msgs?: WeixinMessage[];
  get_updates_buf?: string;
  longpolling_timeout_ms?: number;
}

export interface SendMessageItem {
  type: 1;
  text_item: { text: string };
}

export interface SendMessageBody {
  from_user_id: string;
  to_user_id: string;
  client_id: string;
  message_type: 2;
  message_state: 2;
  context_token?: string;
  item_list: SendMessageItem[];
}

export interface SendMessageRequest {
  msg: SendMessageBody;
  base_info: BaseInfo;
}

export interface SendMessageResponse {
  ret?: number;
  errmsg?: string;
}

export interface NotifyResponse {
  ret?: number;
  errmsg?: string;
}

export interface ApiErrorBody {
  ret?: number;
  errcode?: number;
  errmsg?: string;
}
