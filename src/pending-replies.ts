import type { BotCallback } from "./spotify.ts";

export class RequestCancelled extends Error {
  constructor() {
    super("cancelled");
    this.name = "RequestCancelled";
  }
}

export class RequestTimedOut extends Error {
  constructor() {
    super("timeout");
    this.name = "RequestTimedOut";
  }
}

export type Delivery =
  | { kind: "accepted" }
  | { kind: "unknown" }
  | { kind: "duplicate" }
  | { kind: "expired" }
  | { kind: "cancelled" };

type Waiting = {
  resolve: (reply: BotCallback) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  onAbort: (() => void) | null;
  signal: AbortSignal | null;
};

type Closed = "duplicate" | "expired" | "cancelled";

export class PendingReplies {
  readonly #waiting = new Map<string, Waiting>();
  readonly #closed = new Map<string, Closed>();

  wait(requestId: string, timeoutMs: number, signal?: AbortSignal): Promise<BotCallback> {
    this.#closed.delete(requestId);
    const previous = this.#waiting.get(requestId);
    if (previous !== undefined) this.#settle(requestId, previous, "cancelled", new RequestCancelled());

    return new Promise<BotCallback>((resolve, reject) => {
      const waiting: Waiting = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.#settle(requestId, waiting, "expired", new RequestTimedOut());
        }, timeoutMs),
        onAbort: null,
        signal: signal ?? null,
      };
      if (signal?.aborted) {
        clearTimeout(waiting.timer);
        this.#closed.set(requestId, "cancelled");
        reject(new RequestCancelled());
        return;
      }
      if (signal !== undefined) {
        const onAbort = (): void => {
          this.#settle(requestId, waiting, "cancelled", new RequestCancelled());
        };
        waiting.onAbort = onAbort;
        signal.addEventListener("abort", onAbort, { once: true });
      }
      this.#waiting.set(requestId, waiting);
    });
  }

  deliver(requestId: string, reply: BotCallback): Delivery {
    const closed = this.#closed.get(requestId);
    if (closed !== undefined) return { kind: closed };
    const waiting = this.#waiting.get(requestId);
    if (waiting === undefined) return { kind: "unknown" };
    this.#clear(requestId, waiting);
    this.#closed.set(requestId, "duplicate");
    waiting.resolve(reply);
    return { kind: "accepted" };
  }

  cancel(requestId: string): void {
    const waiting = this.#waiting.get(requestId);
    if (waiting === undefined) {
      if (!this.#closed.has(requestId)) this.#closed.set(requestId, "cancelled");
      return;
    }
    this.#settle(requestId, waiting, "cancelled", new RequestCancelled());
  }

  cancelAll(): void {
    for (const requestId of [...this.#waiting.keys()]) this.cancel(requestId);
  }

  #settle(requestId: string, waiting: Waiting, closed: Closed, error: Error): void {
    if (this.#waiting.get(requestId) !== waiting) return;
    this.#clear(requestId, waiting);
    this.#closed.set(requestId, closed);
    waiting.reject(error);
  }

  #clear(requestId: string, waiting: Waiting): void {
    clearTimeout(waiting.timer);
    if (waiting.signal !== null && waiting.onAbort !== null) {
      waiting.signal.removeEventListener("abort", waiting.onAbort);
    }
    this.#waiting.delete(requestId);
  }
}
