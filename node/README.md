# alchiviz (Node)

Node port of the alchiviz terrain and fold. The fold runs as a WGSL effect on vgpu's Dawn device, and each frame is read back and shown in an SDL window.

## Requirements

- Node 22.18 or later: it runs the TypeScript sources directly
- macOS, Linux or Windows with a GPU Dawn can use; `npx vgpu doctor` checks it

## Install and run

```sh
npm install
npm install-scripts approve @kmamal/sdl @vgpu/adapter-node webgpu @julusian/midi
npm rebuild
npm start
```

```sh
npm start -- --fold mandelbrot --device "eqMac"
```

| Flag | Effect |
|---|---|
| none | system default recording device, tunnel fold |
| `--device <text>` | recording device whose name contains `<text>`, case-insensitive |
| `--fold <name>` | `tunnel`, `rings` or `mandelbrot` |
| `--list-devices` | print recording devices and exit |
| `--list-midi` | print MIDI sources and exit |

| Input | Effect |
|---|---|
| `h` | hide or show the panels; rebind with `h = toggle-ui` style lines in `keys.conf` |
| `midi` button | bindings menu: click a name, then move a knob or pad to bind it |

| Config file | Holds |
|---|---|
| `$XDG_CONFIG_HOME/alchiviz/midi.conf`, else `$HOME/.config/alchiviz/midi.conf` | MIDI bindings and the lights destination |
| `keys.conf` beside it | key for `toggle-ui` |

## Tests and type check

```sh
npm test
npm run check
```

## Source

| File | Holds |
|---|---|
| `src/main.ts` | arguments, window loop, events, vgpu draw and readback |
| `src/capture.ts` | recording device selection and sample pull |
| `src/ui.ts`, `src/panel.ts` | Canvas2D widgets and the panels drawn over the fold |
| `src/stages.ts` | stage list and which knobs and stages are available |
| `src/midi.ts` | midi.conf, bindings, learn, controller lights |
| `src/signal.ts` | sample ring, band split, gain control, levels |
| `src/wave.ts` | the terrain, rasterised into an RGBA buffer |
| `src/fold.ts` | clock, mood, slider wander, beat, shader uniforms |
| `src/mandelbrot.ts` | region centres and reference orbits |
| `src/shader.ts` | the fold as WGSL |

## Limits

- No backdrop or system-output tap.
- The frame renders at the window's logical size; SDL scales it up on high-DPI displays.
- Every frame is copied GPU to CPU before display, since vgpu's Node runtime has no window surface.
