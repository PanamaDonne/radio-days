# Radio Days firmware

This firmware runs on the Waveshare ESP32-S3-DEV-KIT-N16R8. Pins are listed in [HARDWARE.md](../HARDWARE.md). The product rules are in [SPEC.md](../SPEC.md).

The radio stores the Wi-Fi name, Wi-Fi password, cloud endpoint, and device token in NVS. Those values are not in this repository. Production boards should enable flash encryption before a real Wi-Fi password is saved.

## Wire the bench board

* INMP441 VDD to 3V3, GND to GND, L/R to GND, SD to GPIO 4, SCK to GPIO 5, WS to GPIO 6.
* Listen button between GPIO 7 and GND. The pin uses the internal pull-up.
* Lamp MOSFET gate to GPIO 8. The MOSFET switches the E10 lamp on the low side.

The MAX98357A speaker path is reserved for a later ticket.

## Flash

Install [PlatformIO](https://platformio.org/). From this directory:

```sh
pio run -t upload
pio device monitor
```

## First Wi-Fi setup

The setup access point stays off until the listen button is held for 3 seconds. The access point `RadioDays-Setup` uses WPA2 with a random per-device password that is stored on the radio and printed on the serial console. That password is not derived from the MAC address or the broadcast BSSID. Join that network, open `http://192.168.4.1/`, and save the home Wi-Fi name, password, HTTPS cloud endpoint, and device token. The setup window closes after 120 seconds. A save outside that window is refused. The radio restarts and joins the saved network. After a later power cycle it joins the same network again. Hold the listen button again to open a new setup window.

The cloud endpoint and device token stay configurable so the Edge Function can define its own path. The radio refuses an endpoint that is not HTTPS, refuses userinfo in that URL, validates the server certificate, and sends the device token as a Bearer header. The upload body is little-endian 16-bit PCM at 16 kHz mono, labelled `audio/pcm; rate=16000; channels=1; format=s16le`.

## Lamp

Idle, listening, thinking, and speaking follow HARDWARE.md. Offline is a fast blink. Error is a double flash. Those two patterns are distinct from the other lamp states.
