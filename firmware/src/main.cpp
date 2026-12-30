#include <Arduino.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <WebServer.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <driver/i2s_std.h>
#include <math.h>

#include "pins.h"

extern const uint8_t x509_crt_imported_bundle_bin_start[] asm("_binary_x509_crt_bundle_start");
extern const uint8_t x509_crt_imported_bundle_bin_end[] asm("_binary_x509_crt_bundle_end");

static const int SAMPLE_RATE_HZ = 16000;
static const int BYTES_PER_SAMPLE = 2;
static const int BYTES_PER_SECOND = SAMPLE_RATE_HZ * BYTES_PER_SAMPLE;
static const int LISTEN_TIMEOUT_MS = 10000;
static const int END_QUIET_MS = 800;
static const int MAX_UTTERANCE_MS = 15000;
static const int MIN_SPEECH_MS = 1000;
static const int SILENCE_RMS = 500;
static const int FRAME_SAMPLES = 320;
static const int RECONNECT_BASE_MS = 1000;
static const int RECONNECT_CAP_MS = 30000;
static const int UPLOAD_TIMEOUT_MS = 15000;
static const int LAMP_PWM_HZ = 1000;
static const int LAMP_PWM_BITS = 8;
static const int SETUP_HOLD_MS = 3000;
static const int SETUP_WINDOW_MS = 120000;

enum LampState { LAMP_IDLE, LAMP_LISTENING, LAMP_THINKING, LAMP_SPEAKING, LAMP_OFFLINE, LAMP_ERROR };

static Preferences prefs;
static WebServer setupServer(80);
static i2s_chan_handle_t micChan = nullptr;
static LampState lamp = LAMP_OFFLINE;
static bool listening = false;
static bool micOpen = false;
static bool setupMode = false;
static uint32_t setupOpenedAt = 0;
static char apPassword[9] = {0};
static bool utteranceReady = false;
static uint32_t buttonDownAt = 0;
static bool buttonHeld = false;
static uint32_t listenStartedAt = 0;
static uint32_t lastVoiceAt = 0;
static uint32_t heardSpeechAt = 0;
static uint32_t reconnectAttempt = 0;
static uint32_t nextReconnectAt = 0;
static bool wifiWasUp = false;
static uint8_t *utterance = nullptr;
static size_t utteranceBytes = 0;
static const size_t MAX_UTTERANCE_BYTES = BYTES_PER_SECOND * (MAX_UTTERANCE_MS / 1000);

static uint32_t reconnectDelayMs(uint32_t attempt) {
  uint32_t shift = attempt > 16 ? 16 : attempt;
  uint32_t delayMs = RECONNECT_BASE_MS << shift;
  return delayMs > RECONNECT_CAP_MS ? RECONNECT_CAP_MS : delayMs;
}

static float lampBrightness(LampState state, uint32_t nowMs) {
  switch (state) {
    case LAMP_IDLE:
      return 0.02f;
    case LAMP_LISTENING:
      return 0.45f;
    case LAMP_THINKING: {
      uint32_t period = 2500;
      uint32_t phase = nowMs % period;
      float triangle = phase < period / 2 ? (float)phase / (period / 2) : 1.0f - (float)(phase - period / 2) / (period / 2);
      return 0.2f + triangle * 0.6f;
    }
    case LAMP_SPEAKING:
      return 1.0f;
    case LAMP_OFFLINE:
      return ((nowMs / 250) % 2 == 0) ? 0.7f : 0.0f;
    case LAMP_ERROR: {
      uint32_t cycle = nowMs % 1000;
      if (cycle < 100 || (cycle >= 200 && cycle < 300)) return 1.0f;
      return 0.0f;
    }
  }
  return 0.0f;
}

static void writeLamp(uint32_t nowMs) {
  float brightness = lampBrightness(lamp, nowMs);
  if (brightness < 0) brightness = 0;
  if (brightness > 1) brightness = 1;
  uint32_t duty = (uint32_t)(powf(brightness, 2.2f) * 255.0f);
  ledcWrite(PIN_LAMP, duty);
}

static String prefString(const char *key) {
  return prefs.getString(key, "");
}

static bool haveWifi() {
  return prefString("ssid").length() > 0;
}

static void startMic() {
  if (micOpen) return;
  i2s_chan_config_t chanCfg = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_AUTO, I2S_ROLE_MASTER);
  i2s_new_channel(&chanCfg, nullptr, &micChan);
  i2s_std_config_t stdCfg = {};
  stdCfg.clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(SAMPLE_RATE_HZ);
  stdCfg.slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_MONO);
  stdCfg.slot_cfg.slot_mask = I2S_STD_SLOT_LEFT;
  stdCfg.gpio_cfg.mclk = I2S_GPIO_UNUSED;
  stdCfg.gpio_cfg.bclk = (gpio_num_t)PIN_MIC_SCK;
  stdCfg.gpio_cfg.ws = (gpio_num_t)PIN_MIC_WS;
  stdCfg.gpio_cfg.dout = I2S_GPIO_UNUSED;
  stdCfg.gpio_cfg.din = (gpio_num_t)PIN_MIC_SD;
  i2s_channel_init_std_mode(micChan, &stdCfg);
  i2s_channel_enable(micChan);
  micOpen = true;
}

static void stopMic() {
  if (!micOpen) return;
  i2s_channel_disable(micChan);
  i2s_del_channel(micChan);
  micChan = nullptr;
  micOpen = false;
}

static int frameRms(const int16_t *samples, int count) {
  if (count <= 0) return 0;
  double sum = 0;
  for (int i = 0; i < count; i += 1) {
    double sample = samples[i];
    sum += sample * sample;
  }
  return (int)sqrt(sum / count);
}

static bool connectWifi() {
  String ssid = prefString("ssid");
  String password = prefString("pass");
  if (ssid.length() == 0) return false;
  WiFi.mode(WIFI_STA);
  WiFi.begin(ssid.c_str(), password.c_str());
  uint32_t started = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - started < 15000) {
    delay(100);
  }
  password = "";
  return WiFi.status() == WL_CONNECTED;
}

static bool httpsEndpoint(const String &endpoint) {
  if (!endpoint.startsWith("https://")) return false;
  int hostStart = 8;
  int slash = endpoint.indexOf('/', hostStart);
  String authority = slash < 0 ? endpoint.substring(hostStart) : endpoint.substring(hostStart, slash);
  return authority.length() > 0 && authority.indexOf('@') < 0;
}

static void makeApPassword() {
  String stored = prefs.getString("ap-pass", "");
  if (stored.length() >= 8) {
    stored.toCharArray(apPassword, sizeof(apPassword));
    return;
  }
  snprintf(apPassword, sizeof(apPassword), "%08x", (unsigned int)esp_random());
  prefs.putString("ap-pass", apPassword);
}

static void stopSetupPortal() {
  if (!setupMode) return;
  setupServer.stop();
  WiFi.softAPdisconnect(true);
  setupMode = false;
  lamp = LAMP_OFFLINE;
}

static void registerSetupHandlers() {
  setupServer.on("/", HTTP_GET, []() {
    if (!setupMode) {
      setupServer.send(403, "text/plain", "Setup is closed.");
      return;
    }
    setupServer.send(
        200,
        "text/html",
        "<!doctype html><meta name=viewport content='width=device-width'>"
        "<form method=POST action=/save>"
        "<p>Wi-Fi name <input name=ssid required></p>"
        "<p>Wi-Fi password <input name=pass type=password></p>"
        "<p>Cloud endpoint <input name=endpoint required></p>"
        "<p>Device token <input name=token type=password required></p>"
        "<button>Save</button></form>");
  });
  setupServer.on("/save", HTTP_POST, []() {
    if (!setupMode || millis() - setupOpenedAt >= SETUP_WINDOW_MS) {
      setupServer.send(403, "text/plain", "Setup is closed.");
      return;
    }
    String ssid = setupServer.arg("ssid");
    String pass = setupServer.arg("pass");
    String endpoint = setupServer.arg("endpoint");
    String token = setupServer.arg("token");
    if (ssid.length() == 0 || !httpsEndpoint(endpoint) || token.length() == 0) {
      setupServer.send(400, "text/plain", "The radio could not save those settings.");
      return;
    }
    prefs.putString("ssid", ssid);
    prefs.putString("pass", pass);
    prefs.putString("endpoint", endpoint);
    prefs.putString("token", token);
    setupServer.send(200, "text/plain", "Saved. The radio will restart.");
    delay(500);
    ESP.restart();
  });
}

static void startSetupPortal() {
  if (setupMode) return;
  setupMode = true;
  setupOpenedAt = millis();
  WiFi.mode(WIFI_AP);
  makeApPassword();
  WiFi.softAP("RadioDays-Setup", apPassword);
  Serial.printf("Setup access point password: %s\n", apPassword);
  setupServer.begin();
  lamp = LAMP_OFFLINE;
}

static bool uploadUtterance() {
  String endpoint = prefString("endpoint");
  String token = prefString("token");
  if (!httpsEndpoint(endpoint) || token.length() == 0 || utteranceBytes == 0) {
    token = "";
    return false;
  }

  WiFiClientSecure client;
  client.setCACertBundle(
      x509_crt_imported_bundle_bin_start,
      (size_t)(x509_crt_imported_bundle_bin_end - x509_crt_imported_bundle_bin_start));
  HTTPClient https;
  https.setTimeout(UPLOAD_TIMEOUT_MS);
  https.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
  if (!https.begin(client, endpoint)) {
    token = "";
    return false;
  }
  https.addHeader("Authorization", String("Bearer ") + token);
  https.addHeader("Content-Type", "audio/pcm; rate=16000; channels=1; format=s16le");
  int status = https.POST(utterance, utteranceBytes);
  https.end();
  token = "";
  return status >= 200 && status < 300;
}

static void finishListen(bool sendAudio) {
  stopMic();
  listening = false;
  if (!sendAudio) {
    lamp = WiFi.status() == WL_CONNECTED ? LAMP_IDLE : LAMP_OFFLINE;
    utteranceBytes = 0;
    return;
  }
  lamp = LAMP_THINKING;
  writeLamp(millis());
  bool ok = uploadUtterance();
  utteranceBytes = 0;
  lamp = ok ? LAMP_IDLE : LAMP_ERROR;
}

static void pollWifi(uint32_t now) {
  if (setupMode || listening) return;
  if (!utteranceReady) {
    lamp = LAMP_ERROR;
    return;
  }
  bool up = WiFi.status() == WL_CONNECTED;
  if (up) {
    wifiWasUp = true;
    reconnectAttempt = 0;
    if (lamp == LAMP_OFFLINE) lamp = LAMP_IDLE;
    return;
  }
  if (wifiWasUp) {
    wifiWasUp = false;
    lamp = LAMP_OFFLINE;
    nextReconnectAt = now + reconnectDelayMs(reconnectAttempt);
    return;
  }
  lamp = LAMP_OFFLINE;
  if (!haveWifi() || now < nextReconnectAt) return;
  if (connectWifi()) {
    wifiWasUp = true;
    reconnectAttempt = 0;
    lamp = LAMP_IDLE;
    return;
  }
  reconnectAttempt += 1;
  nextReconnectAt = now + reconnectDelayMs(reconnectAttempt - 1);
}

static bool listenReleased() {
  uint32_t now = millis();
  int level = digitalRead(PIN_LISTEN);
  if (level == LOW) {
    if (buttonDownAt == 0) buttonDownAt = now;
    if (!buttonHeld && now - buttonDownAt >= SETUP_HOLD_MS) {
      buttonHeld = true;
      startSetupPortal();
    }
    return false;
  }
  bool shortPress = buttonDownAt != 0 && !buttonHeld && now - buttonDownAt > 30;
  buttonDownAt = 0;
  buttonHeld = false;
  return shortPress;
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_LISTEN, INPUT_PULLUP);
  ledcAttach(PIN_LAMP, LAMP_PWM_HZ, LAMP_PWM_BITS);
  prefs.begin("radio", false);
  registerSetupHandlers();
  utterance = (uint8_t *)ps_malloc(MAX_UTTERANCE_BYTES);
  if (utterance == nullptr) utterance = (uint8_t *)malloc(MAX_UTTERANCE_BYTES);
  utteranceReady = utterance != nullptr;
  if (!utteranceReady) {
    lamp = LAMP_ERROR;
    writeLamp(millis());
    return;
  }

  if (!haveWifi()) {
    lamp = LAMP_OFFLINE;
    return;
  }
  nextReconnectAt = millis();
  pollWifi(millis());
}

void loop() {
  uint32_t now = millis();
  bool shortPress = listenReleased();
  if (setupMode) {
    if (now - setupOpenedAt >= SETUP_WINDOW_MS) stopSetupPortal();
    else setupServer.handleClient();
    writeLamp(now);
    return;
  }

  pollWifi(now);

  if (!listening && shortPress) {
    if (WiFi.status() != WL_CONNECTED) {
      lamp = LAMP_OFFLINE;
    } else if (utterance == nullptr) {
      lamp = LAMP_ERROR;
    } else {
      listening = true;
      listenStartedAt = now;
      lastVoiceAt = now;
      heardSpeechAt = 0;
      utteranceBytes = 0;
      startMic();
      lamp = LAMP_LISTENING;
    }
  }

  if (listening && micOpen) {
    int32_t raw[FRAME_SAMPLES];
    size_t bytesRead = 0;
    i2s_channel_read(micChan, raw, sizeof(raw), &bytesRead, 20);
    int samples = (int)(bytesRead / sizeof(int32_t));
    int16_t pcm[FRAME_SAMPLES];
    for (int i = 0; i < samples; i += 1) pcm[i] = (int16_t)(raw[i] >> 16);
    int rms = frameRms(pcm, samples);
    if (rms >= SILENCE_RMS) {
      lastVoiceAt = now;
      if (heardSpeechAt == 0) heardSpeechAt = now;
    }
    size_t frameBytes = (size_t)samples * BYTES_PER_SAMPLE;
    if (utteranceBytes + frameBytes <= MAX_UTTERANCE_BYTES) {
      memcpy(utterance + utteranceBytes, pcm, frameBytes);
      utteranceBytes += frameBytes;
    }

    bool timedOut = heardSpeechAt == 0 && now - listenStartedAt >= LISTEN_TIMEOUT_MS;
    bool longEnough = heardSpeechAt != 0 && now - listenStartedAt >= MIN_SPEECH_MS;
    bool quietEnded = longEnough && now - lastVoiceAt >= END_QUIET_MS;
    bool maxed = utteranceBytes >= MAX_UTTERANCE_BYTES;
    if (timedOut) finishListen(false);
    else if (quietEnded || maxed) finishListen(heardSpeechAt != 0);
  }

  writeLamp(now);
}
