import {
  END_QUIET_BYTES,
  LISTEN_TIMEOUT_MS,
  MAX_UTTERANCE_BYTES,
  MIN_SPEECH_BYTES,
  SILENCE_RMS,
} from "./listen.ts";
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
  private heardSpeech = false;
  private pending = Buffer.alloc(0);
  private quietBytes = 0;
  private reconnectAttempt = 0;
  private nextReconnectAt = 0;
  private linkUp = false;
  private inflight: Promise<void> = Promise.resolve();
  private readonly bufferReady: boolean;

  constructor(input: {
    store: MemoryRadioStore;
    wifi: RadioWifi;
    mic: RadioMic;
    cloud: RadioCloud;
    allocateUtterance?: () => Buffer | null;
  }) {
    this.store = input.store;
    this.wifi = input.wifi;
    this.mic = input.mic;
    this.cloud = input.cloud;
    this.bufferReady = input.allocateUtterance === undefined || input.allocateUtterance() !== null;
  }

  saveWifi(ssid: string, password: string): void {
    this.store.saveWifi({ ssid, password });
  }

  saveCloud(endpoint: string, token: string): void {
    this.store.saveCloud({ endpoint, token });
  }

  async start(now: number): Promise<void> {
    if (!this.bufferReady) {
      this.lamp = "error";
      return;
    }
    this.nextReconnectAt = now;
    await this.poll(now);
  }

  async poll(now: number): Promise<void> {
    if (!this.bufferReady) {
      this.lamp = "error";
      return;
    }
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
    if (!this.bufferReady) {
      this.lamp = "error";
      return;
    }
    if (!this.wifi.isConnected()) {
      this.lamp = "offline";
      return;
    }
    this.listening = true;
    this.armedAt = now;
    this.heardSpeech = false;
    this.pending = Buffer.alloc(0);
    this.quietBytes = 0;
    this.mic.start();
    this.lamp = "listening";
  }

  feedAudio(frame: Buffer, now: number): void {
    if (!this.listening || this.armedAt === null) return;

    this.pending = Buffer.concat([this.pending, frame]);
    if (isSilence(frame, SILENCE_RMS)) {
      this.quietBytes += frame.length;
    } else {
      this.quietBytes = 0;
      this.heardSpeech = true;
    }

    if (!this.heardSpeech && now - this.armedAt >= LISTEN_TIMEOUT_MS) {
      this.closeMic();
      this.lamp = "idle";
      return;
    }

    const longEnough = this.pending.length > MIN_SPEECH_BYTES;
    const quietEnded = this.heardSpeech && longEnough && this.quietBytes >= END_QUIET_BYTES;
    const maxed = this.pending.length >= MAX_UTTERANCE_BYTES;
    if (!quietEnded && !maxed) return;
    if (!this.heardSpeech || isSilence(this.pending, SILENCE_RMS)) {
      this.closeMic();
      this.lamp = "idle";
      return;
    }

    this.closeMic();
    this.lamp = "thinking";
    this.inflight = this.sendUtterance(this.pending);
  }

  async flush(): Promise<void> {
    await this.inflight;
  }

  private closeMic(): void {
    if (!this.listening) return;
    this.listening = false;
    this.armedAt = null;
    this.heardSpeech = false;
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
