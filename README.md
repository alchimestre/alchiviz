<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="alchiviz: a live waveform feeding a folded tunnel of coloured rings">
</p>

alchiviz draws live audio as a scrolling terrain and folds it on the GPU into a tunnel, rings, a spiral or other shapes, in the browser or in a native desktop window. Every control sits in one panel and can be bound to a MIDI controller.

## Quick start

```sh
docker build -t alchiviz .
docker run --rm -p 8080:80 alchiviz
```

1. Open `http://localhost:8080` in Chrome or Edge.
2. Press **listen** in the **input** folder and allow the microphone.
3. Press `h` to hide the panel.

## Desktop

```sh
npm install
npm run desktop
```

| Flag | Effect |
|---|---|
| `--device <name>` | start on the first source whose name contains `<name>`, such as `system output` or `BlackHole` |
| `--fold <law>` | starting fold: tunnel, rings, spiral, polygon, corridor, twin or ripple |
| `--list-devices` | print recording devices and exit |
| `--list-midi` | print MIDI inputs and exit |

On macOS, `npm run desktop` first compiles `desktop/tap/main.swift` (needs Xcode command line tools); the app then starts on **system output**, else a loopback driver, else the default microphone. Capturing the system output needs the **System Audio Recording** permission in System Settings → Privacy & Security.

The desktop app renders through native WebGPU (Dawn) into an SDL window and reads audio and MIDI natively. Bindings are kept in `$XDG_CONFIG_HOME/alchiviz/midi.conf` (default `~/.config/alchiviz/midi.conf`); `keys.conf` beside it can rebind the panel key with a line such as `h = toggle-ui`.

## How it works

```mermaid
flowchart LR
  source["Mic, loopback device<br/>or system audio"] --> worklet["AudioWorklet<br/>sample ring + gain"]
  worklet --> terrain["terrain bars<br/>drawn on the GPU"]
  terrain --> fold["WebGPU<br/>fold shader"]
  fold --> canvas["canvas"]
  controls["Tweakpane panel<br/>Web MIDI"] --> fold
```

## Requirements

| Need | Detail |
|---|---|
| Browser | Chrome or Edge 113+: WebGPU and Web MIDI |
| Origin | HTTPS, or `http://localhost`: browsers refuse microphone and MIDI elsewhere |
| Build | Docker, or Node 22.18+ for local development and the desktop app |

## Audio sources

| Device entry | Captures |
|---|---|
| **default** | the system's default input |
| a named device | any input, including loopback drivers such as BlackHole |
| **system audio (screen share)** | the screen-share picker's audio: tick **share system audio**, or pick a tab and tick **share tab audio** |

## Controls

| Input | Effect |
|---|---|
| `h` | hide or show the panel |
| **knobs** | speed, window, lanes, colour, mirror, gate, kick, shine (bloom around bright lines, holographic foil — rainbow stripes and a light band sweeping at the music's pace, pearl tint, sparkle, flashes on kicks — and the corridor's glass; 0 turns all three off) |
| **wander** | ticked knobs drift on their own, as far as **intensity** allows; each row shows the knob's live value |
| **stages** | pick a **fold**: tunnel, rings, spiral, polygon (hexagonal walls), corridor (glass floor and ceiling to a horizon), twin (two vortices) or ripple (wavy bands, no centre); switch fold, continuous lanes, spin, mirrors and kick |
| **midi** | per target: first button arms learn (move a knob or pad next), second flips latch/toggle, **clear** unbinds |

MIDI bindings are kept in the browser's `localStorage` under `alchiviz.midi`.

## Deploy behind a reverse proxy

The image serves static files with nginx on container port 80. Behind a reverse proxy such as Traefik, skip `-p` and route to that port over HTTPS.

## Develop

```sh
npm install
npm run dev
```

| Script | Effect |
|---|---|
| `npm run dev` | Vite dev server with reload |
| `npm run build` | static site in `dist/` |
| `npm run desktop` | native window |
| `npm test` | unit tests: signal, fold, shader on a mock GPU, MIDI |
| `npm run check` | TypeScript type check |

| File | Holds |
|---|---|
| `src/app.ts` | shared state, timing and renderer: terrain upload, fold, glow |
| `src/main.ts` | browser entry: canvas, frame loop, keys |
| `src/capture.ts` | browser audio input through an AudioWorklet into the sample ring |
| `src/panel.ts` | browser Tweakpane panel and MIDI menu |
| `src/midi.ts` | bindings, learn, controller lights; Web MIDI ports |
| `src/signal.ts`, `src/wave.ts` | gain control, levels, terrain bars |
| `src/fold.ts`, `src/shader.ts`, `src/stages.ts` | fold parameters, WGSL fold, stage availability |
| `src/glow.ts` | bloom passes: bright, blur at half and quarter size, composite |
| `desktop/main.ts` | desktop entry: SDL window, frame loop, GPU readback |
| `desktop/capture.ts`, `desktop/midi.ts` | system output tap and SDL audio input; native MIDI ports and the `midi.conf` file |
| `desktop/tap/main.swift` | CoreAudio process tap streaming the system output as mono floats on stdout |
| `desktop/panel.ts`, `desktop/ui.ts` | Canvas2D panel and MIDI menu |

## Limits

- Safari has no Web MIDI; Firefox needs a site permission add-on for it.
- System audio sharing depends on browser and OS; on macOS without the picker's system audio box, share a tab or use a loopback device.
- The terrain is drawn at CSS-pixel size; Retina displays upscale it.
- Browsers allow fullscreen only from a click or key press, so a MIDI `fullscreen` pad can be refused.
- The desktop app opens MIDI inputs at start; a controller plugged in later needs a restart.
- The desktop system output tap needs macOS 14.2 or later; elsewhere, capture the output through a loopback device.
