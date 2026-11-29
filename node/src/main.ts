import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import sdl from "@kmamal/sdl";
import midiLibrary from "@julusian/midi";
import { type Canvas, createCanvas } from "@napi-rs/canvas";
import { effect, init, sampler, storage, target, texture } from "vgpu/node";
import { prepareShader } from "@vgpu/wgsl/prepare";
import { Capture, SAMPLE_RATE } from "./capture.ts";
import { Levels, column } from "./signal.ts";
import { drawSource } from "./wave.ts";
import {
  type FoldName, Clock, DEFAULT_WANDER_INTENSITY, FOLDS, FractalMotion, applyWander, beat, defaultSliders, defaultToggles, foldShape, mood, uniforms,
} from "./fold.ts";
import { referenceOrbits } from "./mandelbrot.ts";
import { FOLD_WGSL } from "./shader.ts";
import { Controller, MidiSession, configFile } from "./midi.ts";
import { Ui } from "./ui.ts";
import { type App, type PanelState, drawPanel } from "./panel.ts";

const BYTES_PER_PIXEL = 4;
const MAX_STEP_SECONDS = 0.1;
const MS_PER_SECOND = 1000;
const LEVEL_WINDOW_MIN = 64;
const LEVEL_WINDOW_FPS = 60;
const WINDOW_SIZE = { width: 1180, height: 720 };
const DEFAULT_TOGGLE_UI_KEY = "h";
const DIGIT_NAMES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

type FrameTexture = ReturnType<typeof frameTexture>;
type Surfaces = {
  width: number;
  height: number;
  picture: FrameTexture;
  overlay: FrameTexture;
  output: ReturnType<typeof target>;
  panel: Canvas;
  pixels: Uint8Array;
};
type AppState = PanelState & {
  clock: Clock;
  fractal: FractalMotion;
  uiHidden: boolean;
  elapsed: number;
  base: [number, number] | null;
};

const { values: options } = parseArgs({
  options: {
    device: { type: "string" },
    fold: { type: "string", default: "tunnel" },
    "list-devices": { type: "boolean" },
    "list-midi": { type: "boolean" },
  },
});

if (options["list-devices"]) {
  for (const device of sdl.audio.devices.filter((candidate) => candidate.type === "recording")) console.log(device.name);
  process.exit(0);
}
if (options["list-midi"]) {
  for (const name of midiLibrary.Input.getPortNames()) console.log(name);
  process.exit(0);
}
if (!isFoldName(options.fold)) {
  console.error(`--fold must be one of: ${Object.keys(FOLDS).join(", ")}`);
  process.exit(2);
}

const capture = openCapture();
const gpu = await init();
const window = sdl.video.createWindow({ title: "alchiviz", resizable: true, ...WINDOW_SIZE });
const fold = effect(gpu, prepareShader(FOLD_WGSL), { label: "fold" });
const orbits = referenceOrbits();
const orbitBuffer = storage(gpu, orbits.byteLength, "read");
orbitBuffer.write(orbits);
fold.set({ picked: sampler(gpu, { minFilter: "linear", magFilter: "linear" }), orbits: orbitBuffer });

const state: AppState = {
  levels: new Levels(),
  clock: new Clock(),
  fractal: new FractalMotion(),
  sliders: defaultSliders(),
  toggles: defaultToggles(),
  wandering: new Set(["window"]),
  intensity: DEFAULT_WANDER_INTENSITY,
  animated: defaultSliders(),
  fold: options.fold,
  commands: new Set(),
  uiHidden: false,
  elapsed: 0,
  base: null,
};
const midi = new MidiSession(openController(), configFile("midi.conf"));
const toggleUiKey = loadToggleUiKey();
const ui = new Ui();
const app: App = {
  state,
  midi,
  device: {
    get names() { return capture.names; },
    get selected() { return capture.selected; },
    rate: SAMPLE_RATE,
    select: (index: number) => capture.select(index),
    stalled: () => capture.stalled(performance.now()),
  },
};
listen();

let surfaces: Surfaces | null = null;
let last = performance.now();
while (!window.destroyed) {
  const now = performance.now();
  const step = Math.min((now - last) / MS_PER_SECOND, MAX_STEP_SECONDS);
  last = now;
  midi.poll(state, now);
  runCommands();
  advance(step);
  capture.pull(now);
  follow(step);
  await present();
}
gpu.dispose();
capture.close();
midi.controller?.close();

function openCapture() {
  try {
    return new Capture(sdl, options.device);
  } catch (error) {
    console.error(messageOf(error));
    process.exit(2);
  }
}

// MIDI is optional: without CoreMIDI the app still plays and the menu says so.
function openController() {
  try {
    return new Controller(midiLibrary);
  } catch (error) {
    console.error(`midi unavailable: ${messageOf(error)}`);
    return null;
  }
}

function loadToggleUiKey() {
  const path = configFile("keys.conf");
  let text = "";
  try {
    text = path ? readFileSync(path, "utf8") : "";
  } catch (error) {
    const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
    if (!missing) console.error(`cannot read keys.conf: ${messageOf(error)}`);
  }
  let key = DEFAULT_TOGGLE_UI_KEY;
  for (const line of text.split("\n")) {
    const [name, action] = line.split("#")[0].split("=").map((part) => part.trim());
    if (action === "toggle-ui" && name) key = DIGIT_NAMES.includes(name) ? String(DIGIT_NAMES.indexOf(name)) : name;
  }
  return key;
}

function listen() {
  window.on("mouseMove", ({ x, y }) => ui.move(x, y));
  window.on("mouseButtonDown", ({ x, y }) => ui.press(x, y));
  window.on("mouseButtonUp", () => ui.release());
  // A modifier means the key is part of a shortcut, not the bind.
  window.on("keyDown", ({ key, repeat, shift, ctrl, alt, super: command }) => {
    if (key === toggleUiKey && !repeat && !shift && !ctrl && !alt && !command) state.commands.add("ui");
  });
}

function runCommands() {
  if (state.commands.has("ui")) state.uiHidden = !state.uiHidden;
  if (state.commands.has("fullscreen")) window.setFullscreen(!window.fullscreen);
  state.commands.clear();
}

function advance(step: number) {
  state.elapsed += step;
  state.animated = applyWander(state.sliders, state.wandering, state.intensity, state.elapsed);
  const { animated, levels, toggles } = state;
  const mandelbrot = state.fold === "mandelbrot";
  state.fractal.update(step, mandelbrot ? { lanes: animated.lanes, kick: toggles.kick ? levels.kick * animated.kick : 0 } : null);
  const pace = mandelbrot ? 1 : beat(levels.lowLevel, levels.kick, animated.kick, toggles.kick).pace;
  state.clock.advance(step * animated.speed * pace, mood(state.elapsed));
}

function follow(step: number) {
  const samples = capture.ring.newest();
  if (samples.length === 0) {
    state.levels.silence(step);
    return;
  }
  const tail = Math.min(samples.length, Math.floor(Math.max(LEVEL_WINDOW_MIN, SAMPLE_RATE / LEVEL_WINDOW_FPS)));
  state.levels.update(column(capture.ring, samples.length - tail, samples.length, 0), step);
}

async function present() {
  // Logical size, scaled up by SDL: full Retina pixels cost 4x the CPU raster and readback.
  const { width, height } = window;
  if (width <= 0 || height <= 0) return new Promise(setImmediate);
  const frame = resize(width, height);
  // The fold's virtual canvas keeps the first window size, so a resize reveals more tunnel.
  state.base ??= [width, height];

  drawSource(frame.pixels, width, height, capture.ring, {
    hue: state.animated.colour,
    blur: state.animated.blur,
    gate: state.animated.gate,
    phase: state.clock.turn,
  });
  upload(frame.picture, frame.pixels, width, height);
  upload(frame.overlay, panelPixels(frame, width, height), width, height);

  const { scale, shape } = foldShape({ ...state });
  fold.set({
    u: uniforms({ size: [width, height], canvas: state.base.map((side) => side * scale), clock: state.clock, shape, toggles: state.toggles }),
  });
  fold.draw(frame.output);
  const shown = await frame.output.color.read({ mipLevel: 0, region: "all" });
  if (window.destroyed) return;
  window.render(width, height, width * BYTES_PER_PIXEL, "rgba32", Buffer.from(shown.buffer, shown.byteOffset, shown.byteLength));
}

function panelPixels(frame: Surfaces, width: number, height: number): Uint8ClampedArray {
  const context = frame.panel.getContext("2d");
  context.clearRect(0, 0, width, height);
  if (!state.uiHidden) {
    ui.begin(context);
    drawPanel(ui, app, width);
  }
  return context.getImageData(0, 0, width, height).data;
}

function upload(picture: FrameTexture, pixels: Uint8Array | Uint8ClampedArray, width: number, height: number) {
  gpu.gpu.queue.writeTexture({ texture: picture.gpu }, pixels, { bytesPerRow: width * BYTES_PER_PIXEL }, [width, height]);
}

function resize(width: number, height: number): Surfaces {
  if (surfaces?.width === width && surfaces?.height === height) return surfaces;
  surfaces?.picture.destroy();
  surfaces?.overlay.destroy();
  const picture = frameTexture(width, height);
  const overlay = frameTexture(width, height);
  fold.set({ picture, overlay });
  if (surfaces) surfaces.output.resize([width, height]);
  const output = surfaces?.output ?? target(gpu, { size: [width, height], format: "rgba8unorm" });
  const panel = createCanvas(width, height);
  surfaces = { width, height, picture, overlay, output, panel, pixels: new Uint8Array(width * height * BYTES_PER_PIXEL) };
  return surfaces;
}

function frameTexture(width: number, height: number) {
  return texture(gpu, { kind: "2d", size: [width, height], format: "rgba8unorm", usage: ["texture_binding", "copy_dst"] });
}

function isFoldName(name: string): name is FoldName {
  return Object.hasOwn(FOLDS, name);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
