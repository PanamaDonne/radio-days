import { decideListen, SILENCE_RMS } from "./listen.ts";
import { isSilence } from "./audio.ts";
import type { RadioLampState } from "./radio-lamp.ts";
import type { MemoryRadioStore } from "./radio-store.ts";
import { nextReconnectDelayMs } from "./radio-wifi.ts";

export type RadioWifi = {
  connect(ssid: string, password: string): Promise<boolean>;
  isConnected(): boolean;
};

export type RadioMic = {
  start(): void;
  stop(): void;
};

export type RadioCloud = {
  upload(input: { endpoint: string; token: string; audio: Buffer }): Promise<void>;
};

export class StandaloneRadio {
  lamp: RadioLampState = "offline";
  private readonly store: MemoryRadioStore;
  private readonly wifi: RadioWifi;
  private readonly mic: RadioMic;
  private readonly cloud: RadioCloud;
  private listening = false;
  private armedAt: number | null = null;
  private pending = Buffer.alloc(0);
  private quietBytes = 0;
  private reconnectAttempt = 0;
  private nextReconnectAt = 0;
  private linkUp = false;
  private inflight: Promise<void> = Promise.resolve();

  constructor(input: {
    store: MemoryRadioStore;
    wifi: RadioWifi;
    mic: RadioMic;
    cloud: RadioCloud;
  }) {
    this.store = input.store;
    this.wifi = input.wifi;
    this.mic = input.mic;
    this.cloud = input.cloud;
  }

  saveWifi(ssid: string, password: string): void {
    this.store.saveWifi({ ssid, password });
  }

  saveCloud(endpoint: string, token: string): void {
    this.store.saveCloud({ endpoint, token });
  }

  async start(now: number): Promise<void> {
    this.nextReconnectAt = now;
    await this.poll(now);
  }

  async poll(now: number): Promise<void> {
    if (this.listening) return;
    if (this.wifi.isConnected()) {
      this.linkUp = true;
      this.reconnectAttempt = 0;
      if (this.lamp === "offline") this.lamp = "idle";
      return;
    }

    if (this.linkUp) {
      this.linkUp = false;
      this.lamp = "offline";
      this.nextReconnectAt = now + nextReconnectDelayMs(this.reconnectAttempt);
      return;
    }

    this.lamp = "offline";
    if (now < this.nextReconnectAt) return;

    const credentials = this.store.loadWifi();
    if (credentials === null) {
      this.nextReconnectAt = now + nextReconnectDelayMs(this.reconnectAttempt);
      return;
    }

    const connected = await this.wifi.connect(credentials.ssid, credentials.password);
    if (connected && this.wifi.isConnected()) {
      this.linkUp = true;
      this.reconnectAttempt = 0;
      this.lamp = "idle";
      return;
    }

    this.reconnectAttempt += 1;
    this.nextReconnectAt = now + nextReconnectDelayMs(this.reconnectAttempt - 1);
  }

  pressListen(now: number): void {
    if (this.listening) return;
    if (!this.wifi.isConnected()) {
      this.lamp = "offline";
      return;
    }
    this.listening = true;
    this.armedAt = now;
    this.pending = Buffer.alloc(0);
    this.quietBytes = 0;
    this.mic.start();
    this.lamp = "listening";
  }

  feedAudio(frame: Buffer, now: number): void {
    if (!this.listening || this.armedAt === null) return;

    this.pending = Buffer.concat([this.pending, frame]);
    this.quietBytes = isSilence(frame, SILENCE_RMS) ? this.quietBytes + frame.length : 0;
    const decision = decideListen({
      armed: true,
      armedAt: this.armedAt,
      now,
      pending: this.pending,
      frame,
      quietBytes: this.quietBytes,
    });

    switch (decision) {
      case "wait":
        return;
      case "disarm":
      case "skip-silent":
        this.closeMic();
        this.lamp = "idle";
        return;
      case "transcribe":
        this.closeMic();
        this.lamp = "thinking";
        this.inflight = this.sendUtterance(this.pending);
        return;
      default: {
        const unreachable: never = decision;
        throw new Error(unreachable);
      }
    }
  }

  async flush(): Promise<void> {
    await this.inflight;
  }

  private closeMic(): void {
    if (!this.listening) return;
    this.listening = false;
    this.armedAt = null;
    this.mic.stop();
  }

  private async sendUtterance(audio: Buffer): Promise<void> {
    const settings = this.store.loadCloud();
    if (settings === null) {
      this.lamp = "error";
      return;
    }
    try {
      await this.cloud.upload({
        endpoint: settings.endpoint,
        token: settings.token,
        audio,
      });
      this.lamp = "idle";
    } catch {
      this.lamp = "error";
    }
  }
}
