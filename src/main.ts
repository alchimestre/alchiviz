import { type Gpu, type Texture, effect, frameLoop, init, sampler, storage, surface, texture } from "vgpu";
import { prepareShader } from "@vgpu/wgsl/prepare";
import { Capture, SAMPLE_RATE } from "./capture.ts";
import { Levels, column } from "./signal.ts";
import { drawSource } from "./wave.ts";
import {
  Clock, DEFAULT_WANDER_INTENSITY, FractalMotion, applyWander, beat, defaultSliders, defaultToggles, foldShape, mood, uniforms,
} from "./fold.ts";
import { referenceOrbits } from "./mandelbrot.ts";
import { FOLD_WGSL } from "./shader.ts";
import { Controller, MidiSession } from "./midi.ts";
import { Panel, type PanelState } from "./panel.ts";

const BYTES_PER_PIXEL = 4;
const MAX_STEP_SECONDS = 0.1;
const MS_PER_SECOND = 1000;
const LEVEL_WINDOW_MIN = 64;
const LEVEL_WINDOW_FPS = 60;
const TOGGLE_UI_KEY = "h";

type AppState = PanelState & {
  clock: Clock;
  fractal: FractalMotion;
  elapsed: number;
  base: [number, number] | null;
};
type Picture = { texture: Texture; pixels: Uint8Array; width: number; height: number };

const canvas = document.querySelector("canvas");
if (!canvas) throw new Error("index.html has no canvas");
const capture = new Capture();
const state: AppState = {
  levels: new Levels(),
  clock: new Clock(),
  fractal: new FractalMotion(),
  sliders: defaultSliders(),
  toggles: defaultToggles(),
  wandering: new Set(["window"]),
  intensity: DEFAULT_WANDER_INTENSITY,
  animated: defaultSliders(),
  fold: "tunnel",
  commands: new Set(),
  elapsed: 0,
  base: null,
};
const midi = new MidiSession(null, localStorage);
const panel = new Panel({ state, midi, capture, selectDevice });
listen();
// Chrome holds requestMIDIAccess until its permission prompt is answered; the picture must not wait for it.
void openController().then((controller) => {
  controller?.prefer(midi.bindings.lightsName);
  midi.controller = controller;
});
await start(canvas);

// MIDI is optional: without Web MIDI the app still plays and the menu says so.
async function openController(): Promise<Controller | null> {
  if (!("requestMIDIAccess" in navigator)) return null;
  try {
    return new Controller(await navigator.requestMIDIAccess());
  } catch (error) {
    console.warn(`midi unavailable: ${messageOf(error)}`);
    return null;
  }
}

function selectDevice(deviceId: string): void {
  capture.error = null;
  capture.open(deviceId).catch((error: unknown) => {
    capture.error = `cannot open the input: ${messageOf(error)}`;
  });
}

function listen(): void {
  // A modifier means the key is part of a shortcut; a text field means the key is typing.
  window.addEventListener("keydown", (event) => {
    const typing = event.target instanceof HTMLInputElement;
    const modified = event.shiftKey || event.ctrlKey || event.altKey || event.metaKey;
    if (event.key === TOGGLE_UI_KEY && !event.repeat && !modified && !typing) state.commands.add("ui");
  });
}

async function start(view: HTMLCanvasElement): Promise<void> {
  let gpu: Gpu;
  try {
    gpu = await init();
  } catch (error) {
    showError(`This browser has no usable WebGPU: ${messageOf(error)}`);
    return;
  }
  // CSS pixels, not device pixels: the terrain is drawn on the CPU, and Retina would cost 4x.
  const output = surface(gpu, view, { dpr: 1 });
  const fold = effect(gpu, prepareShader(FOLD_WGSL), { label: "fold" });
  const orbits = referenceOrbits();
  const orbitBuffer = storage(gpu, orbits.byteLength, "read");
  orbitBuffer.write(orbits);
  fold.set({ picked: sampler(gpu, { minFilter: "linear", magFilter: "linear" }), orbits: orbitBuffer });
  let picture: Picture | null = null;
  let last = performance.now();
  frameLoop(gpu, (frame) => {
    const now = performance.now();
    const step = Math.min((now - last) / MS_PER_SECOND, MAX_STEP_SECONDS);
    last = now;
    if (midi.poll(state, now)) panel.refresh();
    runCommands();
    advance(step);
    follow(step);
    panel.update();
    const { width, height } = view;
    if (width === 0 || height === 0) return;
    picture = sized(gpu, picture, width, height);
    fold.set({ picture: picture.texture });
    paint(gpu, picture);
    // The fold's virtual canvas keeps the first size, so a resize reveals more tunnel.
    state.base ??= [width, height];
    const { scale, shape } = foldShape(state);
    const canvasSize = state.base.map((side) => side * scale);
    fold.set({ u: uniforms({ size: [width, height], canvas: canvasSize, clock: state.clock, shape, toggles: state.toggles }) });
    frame.pass(output, fold);
  });
}

function runCommands(): void {
  if (state.commands.has("ui")) panel.toggle();
  if (state.commands.has("fullscreen")) toggleFullscreen();
  state.commands.clear();
}

// Browsers allow fullscreen only from a click or key press, so a MIDI pad can be refused.
function toggleFullscreen(): void {
  const change = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  change.catch((error: unknown) => console.warn(`fullscreen refused: ${messageOf(error)}`));
}

function advance(step: number): void {
  state.elapsed += step;
  Object.assign(state.animated, applyWander(state.sliders, state.wandering, state.intensity, state.elapsed));
  const { animated, levels, toggles } = state;
  const mandelbrot = state.fold === "mandelbrot";
  state.fractal.update(step, mandelbrot ? { lanes: animated.lanes, kick: toggles.kick ? levels.kick * animated.kick : 0 } : null);
  const pace = mandelbrot ? 1 : beat(levels.lowLevel, levels.kick, animated.kick, toggles.kick).pace;
  state.clock.advance(step * animated.speed * pace, mood(state.elapsed));
}

function follow(step: number): void {
  const samples = capture.ring.newest();
  if (samples.length === 0) {
    state.levels.silence(step);
    return;
  }
  const tail = Math.min(samples.length, Math.floor(Math.max(LEVEL_WINDOW_MIN, SAMPLE_RATE / LEVEL_WINDOW_FPS)));
  state.levels.update(column(capture.ring, samples.length - tail, samples.length, 0), step);
}

function sized(gpu: Gpu, picture: Picture | null, width: number, height: number): Picture {
  if (picture?.width === width && picture.height === height) return picture;
  picture?.texture.destroy();
  return {
    texture: texture(gpu, { kind: "2d", size: [width, height], format: "rgba8unorm", usage: ["texture_binding", "copy_dst"] }),
    pixels: new Uint8Array(width * height * BYTES_PER_PIXEL),
    width,
    height,
  };
}

function paint(gpu: Gpu, { texture: target, pixels, width, height }: Picture): void {
  const { colour, blur, gate } = state.animated;
  drawSource(pixels, width, height, capture.ring, { hue: colour, blur, gate, phase: state.clock.turn });
  gpu.gpu.queue.writeTexture({ texture: target.gpu }, pixels, { bytesPerRow: width * BYTES_PER_PIXEL }, [width, height]);
}

function showError(text: string): void {
  const message = document.querySelector("#error");
  if (!message) return;
  message.textContent = text;
  message.removeAttribute("hidden");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
