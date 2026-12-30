export type WifiCredentials = {
  ssid: string;
  password: string;
};

export type CloudSettings = {
  endpoint: string;
  token: string;
};

export class MemoryRadioStore {
  private wifi: WifiCredentials | null = null;
  private cloud: CloudSettings | null = null;

  saveWifi(credentials: WifiCredentials): void {
    this.wifi = { ssid: credentials.ssid, password: credentials.password };
  }

  loadWifi(): WifiCredentials | null {
    if (this.wifi === null) return null;
    return { ssid: this.wifi.ssid, password: this.wifi.password };
  }

  saveCloud(settings: CloudSettings): void {
    this.cloud = { endpoint: settings.endpoint, token: settings.token };
  }

  loadCloud(): CloudSettings | null {
    if (this.cloud === null) return null;
    return { endpoint: this.cloud.endpoint, token: this.cloud.token };
  }
}
