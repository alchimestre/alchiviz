<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="alchiviz: a live waveform feeding a folded tunnel of coloured rings">
</p>

alchiviz draws live audio as a scrolling terrain and folds it on the GPU into a tunnel or rings, entirely in the browser. Every control sits in one panel and can be bound to a MIDI controller.

## Quick start

```sh
docker build -t alchiviz .
docker run --rm -p 8080:80 alchiviz
```

1. Open `http://localhost:8080` in Chrome or Edge.
2. Press **listen** in the **input** folder and allow the microphone.
3. Press `h` to hide the panel.

## How it works

```mermaid
flowchart LR
  source["Mic, loopback device<br/>or system audio"] --> worklet["AudioWorklet<br/>sample ring + gain"]
  worklet --> terrain["CPU terrain<br/>raster"]
  terrain --> fold["WebGPU<br/>fold shader"]
  fold --> canvas["canvas"]
  controls["Tweakpane panel<br/>Web MIDI"] --> fold
```

## Requirements

| Need | Detail |
|---|---|
| Browser | Chrome or Edge 113+: WebGPU and Web MIDI |
| Origin | HTTPS, or `http://localhost`: browsers refuse microphone and MIDI elsewhere |
| Build | Docker, or Node 22.18+ for local development |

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
| **knobs** | speed, window, lanes, colour, blur, mirror, gate, kick, glow (bloom around bright lines; 0 turns the extra passes off) |
| **wander** | how far each ticked knob drifts on its own |
| **stages** | switch fold, continuous lanes, spin, mirrors and kick; pick **tunnel** or **rings** |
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
| `npm test` | unit tests: signal, fold, shader on a mock GPU, MIDI |
| `npm run check` | TypeScript type check |

| File | Holds |
|---|---|
| `src/main.ts` | state, frame loop, WebGPU draw, keys |
| `src/capture.ts` | audio input through an AudioWorklet into the sample ring |
| `src/panel.ts` | Tweakpane panel and MIDI menu |
| `src/midi.ts` | Web MIDI input, bindings, learn, controller lights |
| `src/signal.ts`, `src/wave.ts` | gain control, levels, terrain raster |
| `src/fold.ts`, `src/shader.ts`, `src/stages.ts` | fold parameters, WGSL fold, stage availability |
| `src/glow.ts` | bloom passes: bright, blur at half and quarter size, composite |

## Limits

- Safari has no Web MIDI; Firefox needs a site permission add-on for it.
- System audio sharing depends on browser and OS; on macOS without the picker's system audio box, share a tab or use a loopback device.
- The terrain is drawn on the CPU at CSS-pixel size; Retina displays upscale it.
- Browsers allow fullscreen only from a click or key press, so a MIDI `fullscreen` pad can be refused.
