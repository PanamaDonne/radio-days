# Radio Days hardware

The radio unit is an ESP32-S3 thin client with a speaker, a microphone, and buttons. The enclosure is a BASF CC Recorder 9100, 150×265×65 mm. The product rules are in [SPEC.md](SPEC.md). The parts budget is the rule in that spec.

## Parts

All of these parts are from Electrokit.

### Amplifier

Adafruit MAX98357A, a mono I2S class D amplifier, 3 W. Electrokit article 41016516, 89 kr.

<https://www.electrokit.com/forstarkare-klass-d-3w-mono-i2s>

### Speaker

Visaton FR 10 HM, 4 Ω, Ø100 mm, 20 W, 86 dB. The cutout is 94 mm and the mounting depth is 49 mm. 159 kr.

<https://www.electrokit.com/hogtalare-4ohm-100mm-20w>

Whether this speaker fits in the case is not yet confirmed.

### Vintage lamp

The lamp sits in the cassette bay. It shows what the agent is doing.

* E10 6 V incandescent bulb, 8.50 kr each. Buy at least 2.
* E10 holder, 18 kr.
* MOSFET driver board, 42 kr.

A GPIO pin drives the lamp with PWM. A MOSFET switches the lamp on the low side: the lamp is powered at 5 V, and the MOSFET connects the lamp to ground. The bulb is a 6 V part run at 5 V.

## Bench pins

The bench board is a Waveshare ESP32-S3-DEV-KIT-N16R8. GPIO 19 and GPIO 20 stay free for USB. GPIO 0 stays the BOOT button. GPIO 38 stays the onboard RGB LED.

* INMP441 SD is GPIO 4, SCK is GPIO 5, and WS is GPIO 6. L/R is tied to GND.
* The listen button is GPIO 7 to GND, with the internal pull-up. A short press starts listening. A 3 second hold opens the Wi-Fi setup window.
* The lamp MOSFET gate is GPIO 8.

## Listen button

One button starts a request. The radio does not listen until that button is pressed, and it sends no audio onward without a press. On the bench prototype (a Mac mini), a key or a USB button starts the request while `npm run radio` is in the foreground. The ESP32-S3 uses one of its buttons the same way. The button is not an approval. When the radio asks a question, it listens for the answer.

## Lamp states

The firmware sets the brightness with gamma-corrected PWM at about 1 kHz.

* **Idle** is off, or a very dim glow.
* **Listening**, after the button, is a steady medium glow.
* **Thinking**, while speech-to-text and the language model run, is a slow pulse of 2–3 seconds.
* **Speaking**, during text-to-speech, is full glow.
* **Offline**, when Wi-Fi is down, is a fast blink.
* **Error**, after a failed upload or missing cloud settings, is a double flash.
