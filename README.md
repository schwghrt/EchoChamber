# Echo Chamber (firmware updater)

Hosted with GitHub Pages from the public repo `EchoChamber`
(https://schwghrt.github.io/EchoChamber/): only this folder goes there.

A web page that updates an Echo Bridge or Echo Phone over USB, in Chrome or
Edge (Web Serial). No app to install, no Wi-Fi or Bluetooth.

The Home tab opens first: how to install the page as an app (Chrome and Edge), and what
each tab is for. A link such as `#transcript` opens that tab instead.

## Echo Phone V1

The V1 phone is an ATtiny1616 with no USB. `updi.js` programs it over its one UPDI wire
through a USB adapter (Adafruit UPDI Friend), `phone-v1.js` is its part of the Update tab.
Its firmware is in the `schwghrt/EchoPhone` repository, whose `tools/release.py` writes
`v1/` on the site. `v1/` isn't kept here, and `publish_flasher.py` leaves it alone.

Test, against a simulated chip: `node tools/updi_test/test.mjs`. The simulated chip was
checked with megaTinyCore's own programmer on 2027-01-01.

## How an update works

1. **Connect.** The page opens the unit's USB serial port and sends
   `fwinfo`. The firmware answers with its device (`EchoBridgeV2`,
   `EchoPhoneV2`), build date and time, which app slot it runs from, and how
   big the spare slot is.
2. **Choose.** The latest release from `manifest.json`, or a `firmware.bin`
   from the computer. The page reads the image's device tag
   (`ECHODEV:<device>;`, built into every image by `src/update/fw_update.cpp`)
   and refuses a file for the other device.
3. **Install.** `fwupdate <size> <crc32>`, then 4 KB chunks, each one
   acknowledged after it's written to flash. The firmware checks the CRC, the
   device tag and the image itself, points the bootloader at the new slot and
   restarts.
4. **Confirm.** The new firmware starts as *pending*. It must pass its board
   check (Bridge: the TCA8418 answers; Phone: all three LP5018s answer) and
   run 20 s; then it marks itself good. A crash, a reset or a failed board
   check before that and the bootloader goes back to the old slot. The page
   watches all this and says which way it went.

The flash has two app slots (`partitions.csv`: `app0`, `app1`, 1.94 MB
each), so the firmware that's running is never overwritten.

**Recovery install** (folded section on the page) uses
[esptool-js](https://github.com/espressif/esptool-js) (Apache-2.0, copy in
`vendor/`) through the chip's ROM loader: erases the flash and writes
bootloader, partition table and app. For a unit's first install with the A/B
layout, or a unit whose firmware can't answer. It guesses the device from the
USB chip and flash size (Bridge: CP2102N, 4 MB; Phone: ESP32-S3 USB, 16 MB).
Echo Phone: hold Talk while plugging in. Recovery erases saved settings.

## Hardware ID

A board with a burned-in ID gets the firmware its ID asks for (type, version, PCB revision: `FILES` in
`hwid.js`), not the one that matches what's on it. The Hardware ID tab (`boards.js`)
shows the ID, burns one, and keeps the serial list. All about it: [docs/hardware-id.md](../../docs/hardware-id.md).

## Self-test

The Self-test tab tests the whole unit (Echo Bridge; the Echo Phone has no
tests yet). **Full test** walks through everything in the order that needs
the fewest cable changes: the automatic factory checks, the audio
self-tests with the headset out, the hands-on factory steps up to the
earpiece, the echo test again with the headset in, then the rest of the
hands-on steps. Each part can also run on its own.

- Self-tests: `selftest audio|dsp|echo|beam ui`; `ui` adds one `ST|...` line
  per check (format in `src/audio/dsp_selftest.h`).
- Factory steps: `factory list ui` (one `FSTEP|...` line per step) and
  `factory from <n> to <m>`; the page shows each `FACTORY >>` instruction
  big, with Yes / No / Skip / Stop (sends `yes`, `no`, `skip`, `factory stop`).

The last result of each part is kept in the browser, so the next run shows
what moved. Page: `tests.js`.

## Live monitor, network view and Echo Bus

The Overview and Cave Network tabs use the same USB connection. The page sends
`mon on` (again every 60 s; the unit stops by itself 180 s after the last
one) and `mon off` when you leave those tabs. Code: `src/telemetry/`, page:
`monitor.js` and `packets.js`. Open the page with `?demo` for sample data.

Everything travels as **Echo Bus** frames (Sam, 2026-12-14), the same frames
the cave network will carry, in the spirit of MAVLink. Over USB each frame is
one line, `BUS ` + the frame in hex, among the normal log lines:

| Byte | Field |
|---|---|
| 0 | STX 0xEC |
| 1 | LEN, payload length |
| 2 | SEQ, sender's frame counter |
| 3-4 | SRC, sender unit ID (last two MAC bytes; shown as EB-/EP-xxxx) |
| 5 | DEV: 1 Echo Bridge, 2 Echo Phone (3 was the devkit) |
| 6 | MSG, message id |
| 7.. | payload |
| end | CRC-16/MCRF4XX over LEN..payload plus the message's CRC_EXTRA byte |

MSG 1 STATUS (40 bytes, 4 a second): clock, uptime, battery, power state,
line and ring, who's talking, what's plugged in, volumes, levels in and out
(dBFS), ALC gains, echo canceller ERLE, mic beam, CPU load, and which ports
this device has. Byte layout: `src/telemetry/packet.h` (firmware) and
`packets.js` (page); keep them in step. Messages may grow at the end; a
layout change otherwise needs a new CRC_EXTRA.

MSG 11 POWER (44 bytes, Echo Bridge, USB only: on every change and once a
second): the power state (awake, quiet, getting ready, asleep, listening), what
keeps it there, the time to the next state and what last woke it. The states
and their rules: `src/app/power_state.h`. With the USB cable in, a Bridge stays
awake or quiet; `standby usb` lets it sleep on USB so the rest can be seen. An
Echo Phone never sleeps with the cable in, its console would be gone. The page sends no `mon on` while the unit sleeps, because typing wakes it.

MSG 12 LOOP (177 bytes, Echo Bridge, USB only, 10 a second while the Audio or
Audio paths tab is open): what each step of the audio loop did in the last 100 ms (ten 10 ms
blocks). Every flag comes twice, as it is now and whether it was on in any of
the ten blocks, so a flicker of one block still shows. Also levels, gains, the
echo cancellers, the mic beam and the time each step takes. No sound is sent.
It takes about a third of the serial link, so it needs its own switch: the page
sends `mon audio on` after `mon on`, and `mon audio off` when you leave the tab;
it also stops with `mon`. Collected in `src/audio/loop_report.*`, shown by
`audio-loop.js` (every value) and `audio-paths.js` (the live drawing; its rows
and boxes follow `mixSamples()`, so a new step in a path goes there too). The lists there and in `packets.js` must stay in step; add new
entries at the end. `?demo#audio` plays sample data, made on a PC by the real
audio code: `sh tools/audio_compare/run.sh sample` (run it again after a change
to the layout).

MSG 13 SLEEP (86 bytes) and MSG 14 SLEEP LOG (65 bytes), Echo Bridge, USB only,
for the Sleep tab (`sleep.js`). SLEEP comes on every change and once a second:
every input that can keep the Bridge awake or wake it, one bit each, now and
since the last report, plus the times behind the countdown and the set times
(`user standby`, or `standby fast` for tests). SLEEP LOG is one sleep: when, how long, what woke it, and for a voice wake
whether anything was there; failed tries are entries too. The Bridge keeps the
last 50 (`src/app/sleep_log.h`), also on battery with no cable in. They're in
RAM, and go to flash when USB power comes (opening the port can restart the
Bridge) and before ship mode; a crash or an empty cell loses what's newer. The
page sends `mon sleep on`
once, right after `mon on`, whichever tab is open, because typing later could
wake a sleeping Bridge. The bits are `powerstate::Cond` (`src/app/power_state.h`)
and `WAKE_PINS` (`src/app/app.cpp`): add new ones at the end, there, in
`packets.js` and in the lists of `sleep.js`. `tools/sleep_test` checks the bits
against the rules the Bridge really uses. `?demo#sleep` plays sample data.

MSG 15 POWER USE (118 bytes) and MSG 16 POWER TREND (up to 154 bytes), Echo
Bridge, USB only, for the Power tab (`power.js`). POWER USE is one run on battery:
start, length, charge used, and per activity the time, average, lowest and highest
second. POWER TREND is its current over time, up to 120 points; when they're full, two
become one and each covers twice the time. The page sends `mon power on` once,
right after `mon on`: the Bridge then sends the last 3 runs and keeps the one
going on up to date, once a second (every 12 s asleep). The Bridge records them itself
(`src/power/power_log.h`, tested by `tools/power_test`). The button sends
`onbattery on`: the charger ignores USB, so the draw shows with the cable in.
The activities are `powerlog::Use`: add new ones at the end, there and in
`packets.js`, and name them in `power.js`. The graph draws the readings the page got
itself, one a second, wherever it has them, and the Bridge's own points for the rest.
`?demo#power` plays sample data.

MSG 17 LINE (62 bytes) and MSG 18 LINE LOG (28, 28 or 23 bytes), Echo Bridge, USB
only, for the Cave line tab (`cave.js`). LINE is the state now: phones, open or
shorted, the step of a check or a ring, the next check and what it waits for, the last
measurements and the data counters; on every change (at most 10 a second) and once a
second. LINE LOG is one entry: a line check (routine ones that give about the same share
a row), a ring with the time of each step, or a data message. The Bridge keeps the last
24, 12 and 40 (`src/line/line_log.h`, tested by `tools/line_test`), and saves checks and
rings to flash together with the sleep log. The page sends `mon line on` once, right
after `mon on`. Watching never makes the Bridge check the line more often, because
phones hear the ticks; only the "Check now" button does, with `cave check`. New reasons
go at the end of the enums there, in `packets.js` and in `cave.js`. `?demo#line` plays
sample data.

MSG 19 JOBS (250 bytes, once a second) and MSG 20 JOB SLOW (33 bytes), Echo Bridge, USB
only, for the Main loop tab (`mainloop.js`), after `mon jobs on`. JOBS has, for each of
the main loop's 16 jobs, the time it used, the longest just now and since the start, and
a code for what it's doing, and its part of the longest lap. JOB SLOW is one time a job took 30 ms or more; the Bridge
keeps the last 20. Sleeping isn't counted. Times are by the clock, so they include the
audio task cutting in. A new job goes where it runs in `loopwatch::Job`
(`src/app/loop_watch.h`, tested by `tools/loop_test`), in `jobStates()` in
`src/main.cpp`, in `packets.js` and in `mainloop.js`. `?demo#loop` plays sample data;
its times are made up.

MSG 21 PING (0 to 32 bytes), on the cave line: every awake unit answers with its STATUS
and its HELLO. The page sends `modem ping` when the Cave Network tab opens and with the Ping
button; the unit says `PING sent`, and `PING done, <n> answered` 8 to 17 s later. It
asks three times, the second and third with the IDs it has heard, because two units
that answer in the same moment spoil each other's messages. Rules: `src/line/ping.h`,
tested by `tools/line_test`. A sleeping unit doesn't hear it. Firmware from before it
drops it as unknown.

**The map** (`map.js`), on top of the Cave Network tab: the units as a picture, on one line, lit up while they talk
or ring. Who talks comes from AUDIO; the unit on the cable says so in its STATUS. Speech
on the line while no unit says it's talking, or a ring no unit announced with RING, is drawn
as a legacy phone, one icon for all of them. Echo Phones send no data yet, so they look the same. The spacing means nothing
until RANGE exists. Rules: `mapVoice()`. `?demo#network` plays sample data:
one made-up minute that drives the map, the units and the messages together.

Planned messages: EVENT (ring, PTT, call, low battery, fault), TIME (pass the
clock on), RANGE (Echo Monitor distances). Each unit passes frames it has
received and checked up the USB link unchanged. The other way, `BUS <hex>`
from the computer is checked and sent out on the cave network as it is (for
debugging; the unit answers `BUS HELD` until the network exists).

The event log is the unit's normal log lines (`[app] ...`, `[power] ...`).

**Clock:** neither board has a 32 kHz crystal or a backup battery for a clock,
so the page sets the time on every connect (`time set <unix seconds>`). It
survives sleep and restarts (including updates), not ship mode or a flat cell.

## Terminal

The unit's console on the page (`terminal.js`), as in `pio device monitor`. It
keeps the last 5000 lines from any tab, and leaves out the frames and what the page
itself asks (`mon`, `fwinfo`, `time set`) unless you typed it. `fwupdate` and
`fwprompts` are refused: a file has to follow them.

## Unit log

Each unit keeps a log in its own flash partition (`elog`, 128 KB, about 2000
entries; oldest are overwritten). Every entry has the boot number, time since
that boot, the clock time if it was set, a code, a level, a short text and five
number fields. A new entry is written once the unit is quiet, so logging never
interrupts audio; shutdowns and updates write straight away.

Console: `log` (newest 40), `log all`, `log dump` (Echo Bus LOG frames, MSG 2,
for the page), `clearlog` (or `log clear`).

The page's **Log** tab reads it, saves it as text, and offers to clear it
(click twice to confirm).

## Ports

| Device | Port | Notes |
|---|---|---|
| Echo Phone | its USB-C (ESP32-S3 USB-Serial-JTAG) | ~30 s for an update |
| Echo Bridge | the CP2102N port (not the cell phone port) | 115200 baud, ~2½ min |
| Echo Bridge cell port | not yet | needs a serial interface next to the USB audio |

## Publishing a release

Build in PlatformIO, then in the PlatformIO terminal:

    python tools/flasher_release.py EchoBridgeV2 EchoPhoneV2 --notes "What changed"

This copies `firmware.bin`, `bootloader.bin`, `partitions.bin` and the voice
prompts image (`prompts/<device>.bin`) into
`web/flasher/firmware/<device>/<build time>/` and adds the release to the top
of `manifest.json` (5 kept per device). Then copy it to the site and push:

    python tools/publish_flasher.py        (EchoChamber clone next to this repo, or give its folder)

then commit and push the EchoChamber repo in GitHub Desktop. In this repo,
commit only `web/flasher/manifest.json` (the release list); the binaries
under `web/flasher/firmware/` are ignored here and live on the site.

Voice prompts (2026-12-18) live in their own flash partition (0x2D0000, 1 MB),
not in the app. A normal update sends them (`fwprompts`) only when the unit's
`FWINFO prompts=<crc>` differs from the release's `promptsCrc`. A unit with the
older flash layout (`promptsmax=0`) needs one "Recovery: full install", which
writes bootloader, partition table, app and prompts. By cable:
`pio run -e EchoBridgeV2 -t prompts`.

## Trying it locally

Web Serial needs `https://` or `localhost`. From the repo root:

    python -m http.server 8000 --directory web/flasher

then open http://localhost:8000 in Chrome. Close the PlatformIO serial
monitor first; only one program can have the port open.

## Logo

`assets/logo.png` is the Echo Products logo (Sam's artwork with a transparent
background, trimmed and scaled to 192 px tall; shown 64 px tall on the dark page).
`assets/icon.png` is the tab icon (the sound bars only). Keep the names, or change
`index.html`.
