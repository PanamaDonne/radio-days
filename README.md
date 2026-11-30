# Radio Days

Radio Days är en röstagent i en gammal kassettspelare. En ESP32-S3 pratar med en lokal hemserver. Specen är [SPEC.md](SPEC.md) (v2.1). v1 är English.

Radion lär sig användarens vanor och kan agera på dem på egen hand. Vanedata stannar på den lokala hemservern. Användaren kan stänga av den autonomin, och kan rätta eller radera en vana. Detaljer finns i [SPEC.md](SPEC.md).

Teammotorn från Laget Bots är avstängd. Repot behåller TypeScript, CI, hemlighetsskanning, licensen och synk av skills.

## Milstolpe 1

Koden följer spec v2.1. Radion är en ESP32-S3, en tunn klient, och husets backend är en lokal hemserver (referens: Mac mini M4). v1 pratar bara med modeller på den servern. Inget tal eller samtal lämnar hemmet, och inget i v1 kostar per anrop.

`npm run radio` lyssnar efter ”Kör Radio” och svarar. Ljudenheten står i `radio-days.config.json` under `audioDevice`. Chatten går till en lokal modellserver. Adressen sätts med `RADIO_DAYS_PROVIDER_BASE_URL` och måste vara loopback eller hemnätverket, till exempel `http://127.0.0.1:11434/v1`. En https-adress till ett moln, eller en publik IP, avvisas och anropas inte. Modellen väljs med `RADIO_DAYS_MODEL`. En valfri nyckel i `RADIO_DAYS_API_KEY` skickas bara dit, som Bearer, när adressen är lokal.

Lokal taligenkänning är KB-Whisper base (`KBLab/kb-whisper-base`). Rösten är Piper `sv_SE-nst-medium` och ligger kvar i minnet mellan svar. Installera paketen med `pip install -r requirements.txt`. Första körningen hämtar modellvikterna till `models/`. Röstfilen `models/sv_SE-nst-medium.onnx` måste ligga på plats. Testerna använder mockar och anropar inte modellerna.

Efter ”Kör Radio” väntar radion högst tio sekunder och skickar högst ett yttrande till modellen. Efter de tio sekunderna, eller efter ett misslyckat varv, krävs väckfrasen igen. Text utan bokstav efter väckfrasen, till exempel ”kör radio 2”, ”-” eller ”0”, skickas inte. Tyst ljud skickas inte till taligenkänningen. Ett yttrande slutar vid första tysta biten efter ungefär en sekund, senast efter femton sekunder, med tröskeln rms 500. Ett kommando i samma andetag klipps inte vid två sekunder. Den tröskeln kan behöva justeras efter ett riktigt prov, för en kort paus kan klippa meningen. Taligenkänning som hör väckfrasen lite fel, till exempel ”Kör radig”, räknas ändå. ”Kör, radio!” gör det också. ”Kör radion”, ”Kör radios”, ”Kör radiot”, ”Kör radie”, ”kör radio-appen” och ”kör radi0” gör det inte. Radions eget uppspelade ljud skickas inte till taligenkänningen. Tokentaket gäller det pågående samtalet och nollställs när radion går tillbaka till vila. När ett svar har talats skrivs millisekunderna ensamma på standard error.

`sh scripts/precheck-container.sh` hämtar KB-Whisper base och Piper-rösten om de saknas, kontrollerar röstfilens sha256, och mäter i en gräns på 4 kärnor och 2 GB. Skriptet ändrar inte förälderns cgroup-styrning. En egen gräns används bara om cpu och minne redan är påslagna där. Mätningen läser det inspelade yttrandet `test/fixtures/utterance-16k-s16le.pcm`, kör taligenkänning och röst lokalt utan nät, kräver att transkriptet väcker, och anropar inte chattmodellen. `latencyMs` är tiden från att talet tar slut till att svarsljudet finns (`latencyKind` är `model`). Det är en grov förhandskoll. Den är inte 3-sekundersmätningen. Den görs mot den lokala hemservern, med radion på hemnätverket. Om gränsen inte går att sätta står det på standard error.

Kräver Node 24.

## Kontroller

- `npm run typecheck`
- `npm run lint`
- `npm run test`
- `npm run check` kör alla tre
- `npm run sync-skills` hämtar skills från `~/Desktop/skills`
