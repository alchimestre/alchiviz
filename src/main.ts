import { type Gpu, frameLoop, init, surface } from "vgpu";
import { Capture } from "./capture.ts";
import { Renderer, advance, createState, follow } from "./app.ts";
import { Controller, MidiSession, webPorts } from "./midi.ts";
import { Panel } from "./panel.ts";

const MAX_STEP_SECONDS = 0.1;
const MS_PER_SECOND = 1000;
const TOGGLE_UI_KEY = "h";
const WEB_WANDER_INTENSITY = 0.27;

const canvas = document.querySelector("canvas");
if (!canvas) throw new Error("index.html has no canvas");
const capture = new Capture();
const state = createState();
Object.assign(state.sliders, { speed: 0.81, window: 1.92, mirror: 8, gate: 0.96, kick: 0.77, glow: 0.35, shimmer: 0.43 });
state.toggles.continuous = true;
state.wandering = new Set(["speed", "window", "colour", "mirror", "gate"]);
state.intensity = WEB_WANDER_INTENSITY;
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
    return new Controller(webPorts(await navigator.requestMIDIAccess()));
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
  // CSS pixels, not device pixels: Retina would cost 4x the fold's nine taps per pixel.
  const output = surface(gpu, view, { dpr: 1 });
  const renderer = new Renderer(gpu);
  let last = performance.now();
  frameLoop(gpu, (frame) => {
    const now = performance.now();
    const step = Math.min((now - last) / MS_PER_SECOND, MAX_STEP_SECONDS);
    last = now;
    if (midi.poll(state, now)) panel.refresh();
    runCommands();
    advance(state, step);
    follow(state, capture.ring, step);
    panel.update();
    renderer.draw(frame, output, state, capture.ring);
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

function showError(text: string): void {
  const message = document.querySelector("#error");
  if (!message) return;
  message.textContent = text;
  message.removeAttribute("hidden");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
