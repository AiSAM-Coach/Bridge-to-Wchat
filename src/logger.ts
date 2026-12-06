export interface Logger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

export function redactSecrets(message: string): string {
  return message
    .replace(/Bearer\s+\S+/gi, "Bearer ***")
    .replace(
      /(bot_token|bridge_token|webhook_secret|context_token)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
      "$1$2***",
    );
}

export function createLogger(scope = "bridge"): Logger {
  const write = (level: "debug" | "info" | "warn" | "error", message: string): void => {
    const line = `${new Date().toISOString()} ${level} ${scope} ${redactSecrets(message)}`;
    console.error(line);
  };
  return {
    debug(message) {
      if (process.env.LOG_LEVEL === "debug") write("debug", message);
    },
    info(message) {
      write("info", message);
    },
    warn(message) {
      write("warn", message);
    },
    error(message) {
      write("error", message);
    },
  };
}

export const silentLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};
