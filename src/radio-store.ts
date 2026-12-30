import { existsSync, readFileSync, writeFileSync } from "node:fs";

export type WifiCredentials = {
  ssid: string;
  password: string;
};

export type CloudSettings = {
  endpoint: string;
  token: string;
};

type StoredRadio = {
  wifi: WifiCredentials | null;
  cloud: CloudSettings | null;
};

export class MemoryRadioStore {
  private wifi: WifiCredentials | null = null;
  private cloud: CloudSettings | null = null;
  private readonly path: string | null;

  constructor(path: string | null = null) {
    this.path = path;
    if (path === null || !existsSync(path)) return;
    const stored = JSON.parse(readFileSync(path, "utf8")) as StoredRadio;
    this.wifi = stored.wifi;
    this.cloud = stored.cloud;
  }

  saveWifi(credentials: WifiCredentials): void {
    this.wifi = { ssid: credentials.ssid, password: credentials.password };
    this.persist();
  }

  loadWifi(): WifiCredentials | null {
    if (this.wifi === null) return null;
    return { ssid: this.wifi.ssid, password: this.wifi.password };
  }

  saveCloud(settings: CloudSettings): void {
    this.cloud = { endpoint: settings.endpoint, token: settings.token };
    this.persist();
  }

  loadCloud(): CloudSettings | null {
    if (this.cloud === null) return null;
    return { endpoint: this.cloud.endpoint, token: this.cloud.token };
  }

  private persist(): void {
    if (this.path === null) return;
    writeFileSync(this.path, JSON.stringify({ wifi: this.wifi, cloud: this.cloud }));
  }
}
