import type { CloudSettings, MemoryRadioStore, WifiCredentials } from "./radio-store.ts";

export const SETUP_HOLD_MS = 3_000;
export const SETUP_WINDOW_MS = 120_000;

export function makeSetupApPassword(randomBytes: Uint8Array): string {
  if (randomBytes.length < 4) {
    throw new Error("The setup access point password needs four random bytes.");
  }
  return Buffer.from(randomBytes.subarray(0, 4)).toString("hex");
}

export class SetupWindow {
  private readonly apPassword: string;
  private openedAt: number | null = null;

  constructor(apPassword: string) {
    this.apPassword = apPassword;
  }

  openFromHold(now: number): void {
    this.openedAt = now;
  }

  isOpen(now: number): boolean {
    if (this.openedAt === null) return false;
    if (now - this.openedAt >= SETUP_WINDOW_MS) {
      this.openedAt = null;
      return false;
    }
    return true;
  }

  canReachPortal(apPassword: string): boolean {
    return apPassword.length > 0 && apPassword === this.apPassword;
  }

  save(
    input: WifiCredentials & CloudSettings & { apPassword: string; now: number },
    store: MemoryRadioStore,
  ): boolean {
    if (!this.isOpen(input.now)) return false;
    if (!this.canReachPortal(input.apPassword)) return false;
    if (input.ssid.trim().length === 0) return false;
    if (!httpsEndpoint(input.endpoint) || input.token.trim().length === 0) return false;
    store.saveWifi({ ssid: input.ssid, password: input.password });
    store.saveCloud({ endpoint: input.endpoint, token: input.token });
    this.openedAt = null;
    return true;
  }
}

function httpsEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}
