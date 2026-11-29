import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { parseArgs } from "node:util";
import sdl from "@kmamal/sdl";
import midiLibrary from "@julusian/midi";
import { type Canvas, createCanvas } from "@napi-rs/canvas";
import { type Target, frame, init, target } from "vgpu/node";
import { Renderer, advance, createState, follow } from "../src/app.ts";
import { FOLDS, type FoldName } from "../src/fold.ts";
import { Controller, MidiSession } from "../src/midi.ts";
import { SAMPLE_RATE } from "../src/signal.ts";
import { Capture } from "./capture.ts";
import { configFile, fileStore, nativePorts } from "./midi.ts";
import { type App, drawPanel } from "./panel.ts";
import { Ui } from "./ui.ts";

const BYTES_PER_PIXEL = 4;
const OPAQUE = 255;
const MAX_STEP_SECONDS = 0.1;
const MS_PER_SECOND = 1000;
const WINDOW_SIZE = { width: 1180, height: 720 };
const DEFAULT_TOGGLE_UI_KEY = "h";
const DIGIT_NAMES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const USAGE_EXIT = 2;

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
  process.exit(USAGE_EXIT);
}

const capture = openCapture();
const gpu = await init();
const window = sdl.video.createWindow({ title: "alchiviz", resizable: true, ...WINDOW_SIZE });
const renderer = new Renderer(gpu);
const state = createState();
state.fold = options.fold;
const ports = openPorts();
const midiPath = configFile("midi.conf");
const midi = new MidiSession(ports && new Controller(ports), midiPath ? fileStore(midiPath) : { getItem: () => null, setItem() {} });
if (!midiPath) midi.status = "no config directory: set HOME or XDG_CONFIG_HOME";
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
let uiHidden = false;
listen();

let output: Target | null = null;
let panel: Canvas | null = null;
let last = performance.now();
while (!window.destroyed) {
  const now = performance.now();
  const step = Math.min((now - last) / MS_PER_SECOND, MAX_STEP_SECONDS);
  last = now;
  midi.poll(state, now);
  runCommands();
  advance(state, step);
  capture.pull(now);
  follow(state, capture.ring, step);
  await present();
}
gpu.dispose();
capture.close();
ports?.close();

function openCapture(): Capture {
  try {
    return new Capture(sdl, options.device);
  } catch (error) {
    console.error(messageOf(error));
    process.exit(USAGE_EXIT);
  }
}

// MIDI is optional: without a MIDI system the app still plays and the menu says so.
function openPorts() {
  try {
    return nativePorts(midiLibrary);
  } catch (error) {
    console.error(`midi unavailable: ${messageOf(error)}`);
    return null;
  }
}

function loadToggleUiKey(): string {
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

function listen(): void {
  window.on("mouseMove", ({ x, y }) => ui.move(x, y));
  window.on("mouseButtonDown", ({ x, y }) => ui.press(x, y));
  window.on("mouseButtonUp", () => ui.release());
  // A modifier means the key is part of a shortcut, not the bind.
  window.on("keyDown", ({ key, repeat, shift, ctrl, alt, super: command }) => {
    if (key === toggleUiKey && !repeat && !shift && !ctrl && !alt && !command) state.commands.add("ui");
  });
}

function runCommands(): void {
  if (state.commands.has("ui")) uiHidden = !uiHidden;
  if (state.commands.has("fullscreen")) window.setFullscreen(!window.fullscreen);
  state.commands.clear();
}

// Logical size, scaled up by SDL: full Retina pixels cost 4x the GPU fill and the readback.
async function present(): Promise<void> {
  const { width, height } = window;
  if (width <= 0 || height <= 0) return setImmediate();
  const shown = resized(width, height);
  frame(gpu, (current) => renderer.draw(current, shown, state, capture.ring));
  const pixels = await shown.color.read({ mipLevel: 0, region: "all" });
  if (window.destroyed) return;
  if (!uiHidden) overlay(pixels, panelPixels(width, height));
  window.render(width, height, width * BYTES_PER_PIXEL, "rgba32", Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength));
}

function resized(width: number, height: number): Target {
  if (output && output.size[0] === width && output.size[1] === height) return output;
  output ??= target(gpu, { size: [width, height], format: "rgba8unorm" });
  output.resize([width, height]);
  panel = createCanvas(width, height);
  return output;
}

function panelPixels(width: number, height: number): Uint8ClampedArray {
  const context = panel!.getContext("2d");
  context.clearRect(0, 0, width, height);
  ui.begin(context);
  drawPanel(ui, app, width);
  return context.getImageData(0, 0, width, height).data;
}

// The panel over the frame, by its alpha; the panel is mostly empty, so most pixels are skipped.
function overlay(frame: Uint8Array, panelRgba: Uint8ClampedArray): void {
  for (let at = 0; at < frame.length; at += BYTES_PER_PIXEL) {
    const alpha = panelRgba[at + 3];
    if (alpha === 0) continue;
    for (let channel = 0; channel < 3; channel++) {
      frame[at + channel] += ((panelRgba[at + channel] - frame[at + channel]) * alpha) / OPAQUE;
    }
  }
}

function isFoldName(name: string): name is FoldName {
  return Object.hasOwn(FOLDS, name);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
