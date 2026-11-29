# alchiviz

Real-time audio visualiser that runs entirely in the browser: the microphone or a loopback input drives a terrain that a WebGPU shader folds into a tunnel, rings or a Mandelbrot zoom. Controls are a Tweakpane panel, and any MIDI controller can be bound to them.

## Requirements

| Need | Why |
|---|---|
| Chrome or Edge 113+ | WebGPU and Web MIDI; Safari has no Web MIDI, Firefox gates it behind a site permission add-on |
| HTTPS or `localhost` | browsers only grant microphone and MIDI access to secure origins |
| Docker, or Node 22.18+ | to serve the static build |

## Run with Docker

```sh
docker build -t alchiviz .
docker run --rm -p 8080:80 alchiviz
```

Open `http://localhost:8080`, then press **listen** in the input folder.

## Develop

```sh
npm install
npm run dev
```

| Script | Effect |
|---|---|
| `npm run dev` | Vite dev server with reload |
| `npm run build` | static site in `dist/` |
| `npm test` | unit tests on the signal, fold, shader (mock GPU) and MIDI logic |
| `npm run check` | TypeScript type check |

## Controls

| Input | Effect |
|---|---|
| `h` | hide or show the panel |
| **input → device** | pick the recording device; names appear after the first **listen** grant. **system audio** opens the screen-share picker: tick **share system audio**, or pick a tab and tick **share tab audio** |
| **midi** folder | per target: first button arms learn (move a knob or pad next), second flips latch/toggle, **clear** unbinds |

MIDI bindings and the lights destination are saved in the browser's `localStorage` under `alchiviz.midi`, in the `midi.conf` text format.

## Source

| File | Holds |
|---|---|
| `src/main.ts` | state, frame loop, WebGPU draw, key handling |
| `src/capture.ts` | `getUserMedia` input through an AudioWorklet into the sample ring |
| `src/panel.ts` | Tweakpane panel and MIDI menu |
| `src/midi.ts` | Web MIDI input, bindings, learn, controller lights |
| `src/signal.ts`, `src/wave.ts` | gain control, levels, CPU terrain raster |
| `src/fold.ts`, `src/mandelbrot.ts`, `src/shader.ts` | fold parameters, reference orbits, WGSL fold |
| `src/stages.ts` | stage list and which knobs and stages are available |

## Limits

- The terrain is drawn on the CPU at CSS-pixel size; Retina displays upscale it.
- Browsers allow fullscreen only from a click or key press, so a MIDI `fullscreen` pad can be refused.
- System audio is Chrome-only and depends on the OS: Windows and ChromeOS share the whole output; on macOS, if the picker has no system audio box, share a tab or route output through a loopback device such as BlackHole.
