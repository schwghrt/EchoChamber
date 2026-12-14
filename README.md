# Echo Chamber (firmware updater)

Hosted with GitHub Pages from the public repo `EchoChamber`
(https://schwghrt.github.io/EchoChamber/): only this folder goes there.

A web page that updates an Echo Bridge or Echo Phone over USB, in Chrome or
Edge (Web Serial). No app to install, no Wi-Fi or Bluetooth.

## How an update works

1. **Connect.** The page opens the unit's USB serial port and sends
   `fwinfo`. The firmware answers with its device (`echobridge`,
   `echophone`), build date and time, which app slot it runs from, and how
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

## Live monitor and network view

The Monitor and Network tabs use the same USB connection. The page sends
`mon on` (again every 60 s; the unit stops by itself 180 s after the last
one) and `mon off` when you leave those tabs. Code: `src/telemetry/`, page:
`monitor.js`. Open the page with `?demo` to see made-up sample data.

The unit prints one status line every 250 ms:

    MON {"id":"EB-3F2A","dev":"echobridge","t":81234,"utc":1797285600,"bat":{...},...}

| Field | Meaning |
|---|---|
| id | Unit ID: EB / EP / DK + last two MAC bytes |
| t, utc | ms since boot; clock in Unix seconds (null until set) |
| bat | in (cell present), pct, mv, ma (null on USB / Echo Phone), chg: battery, usb, charging, full |
| pwr | active, quiet (amps off, LEDs dim), dark (idle on USB) |
| line, ring | Bridge cave line: phones, open, shorted, unknown; ring: in, out or "" |
| talk | ptt, hs (headset PTT), cave (voice from the line), radio, call: 0/1 |
| in, out | peak level per channel, whole dBFS (-99 = silence); outputs after the limiter |
| alc, erle | ALC gain and echo canceller ERLE in dB (null = canceller off) |
| beam | Echo Phone: on, az (degrees, 0 = logo), spread (dB), sw (switches) |
| vol, plug | [speaker, headset] steps 0-10; what's plugged in |
| cpu | Bridge audio core load, % |

The event log is the unit's normal log lines (`[app] ...`, `[power] ...`).
Once the cave network exists, each unit buffers what it receives and, once a
packet is decoded and checked, passes it up as `BUS {"from":"EP-1A2B","type":...}`;
raw packet bytes are a debug option only (Sam, 2026-12-14).

**Clock:** neither board has a 32 kHz crystal or a backup battery for a clock,
so the page sets the time on every connect (`time set <unix seconds>`). It
survives sleep and restarts (including updates), not ship mode or a flat cell.

## Ports

| Device | Port | Notes |
|---|---|---|
| Echo Phone | its USB-C (ESP32-S3 USB-Serial-JTAG) | ~30 s for an update |
| Echo Bridge | the CP2102N port (not the cell phone port) | 115200 baud, ~2½ min |
| Echo Bridge cell port | not yet | needs a serial interface next to the USB audio |

## Publishing a release

Build in PlatformIO, then in the PlatformIO terminal:

    python tools/flasher_release.py echobridge_rev2 echophone --notes "What changed"

This copies `firmware.bin`, `bootloader.bin` and `partitions.bin` into
`web/flasher/firmware/<device>/<build time>/` and adds the release to the top
of `manifest.json` (5 kept per device). Then publish the `web/flasher` folder
wherever the page is hosted.

## Trying it locally

Web Serial needs `https://` or `localhost`. From the repo root:

    python -m http.server 8000 --directory web/flasher

then open http://localhost:8000 in Chrome. Close the PlatformIO serial
monitor first; only one program can have the port open.

## Logo

`assets/logo.svg` is a placeholder. Replace it with the Echo Products logo
(same file name), or change the `<img>` in `index.html`.
