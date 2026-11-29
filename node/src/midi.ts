// Controller input, the binding table and its config file, and the lights
// written back to the controller.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Input as MidiInput, Output as MidiOutput } from "@julusian/midi";
import { FOLDS, PARAMETERS, trackValue, tracks, type FoldName, type Parameter, type Sliders, type Stage, type Toggles } from "./fold.ts";
import { STAGES } from "./stages.ts";

export type Signature = { kind: "cc" | "note"; channel: number | null; control: number };
export type Message = { kind: "cc" | "note"; channel: number; control: number; value: number };
export type Mode = "absolute" | "latch" | "toggle";
export type Binding = { signature: Signature; target: string; mode: Mode; lastMs: number; lit: "lit" | "off" | null };
export type Sink = { sliders: Sliders; intensity: number; wandering: Set<string>; toggles: Toggles; fold: FoldName; commands: Set<string> };

export const PRESS_GAP_MS = 250;
export const LIGHTS_SETTLE_MS = 120;
const ECHO_WINDOW_MS = 80;
const RESOLVE_RETRY_MS = 1000;
const MIN_SHARED_PREFIX = 7;
const RECENT_LIGHTS = 32;
const DATA_MAX = 127;
const ON_THRESHOLD = 64;
const MESSAGE_BYTES = 3;
const KIND_MASK = 0xf0;
const CHANNEL_MASK = 0x0f;
const CHANNEL_MAX = 15;
const NOTE_OFF = 0x80;
const NOTE_ON = 0x90;
const CONTROL_CHANGE = 0xb0;
// 127 is white; anything else leaves the pad's own colour from the controller's mode.
const COLOUR_VALUE = { off: 127, lit: 0 };
const MODES: readonly Mode[] = ["absolute", "latch", "toggle"];
const COMMANDS = ["fullscreen", "ui"];

const isMode = (name: string): name is Mode => MODES.some((mode) => mode === name);
const isStage = (name: string): name is Stage => STAGES.some((stage) => stage === name);
const isFold = (name: string): name is FoldName => Object.hasOwn(FOLDS, name);
const isParameter = (name: string): name is Parameter => Object.hasOwn(tracks, name);

export const TARGET_COLUMNS: [title: string, targets: string[]][] = [
  ["sliders", ["intensity", ...PARAMETERS]],
  ["stages", STAGES.map((stage) => `stage ${stage}`)],
  ["wander ticks", PARAMETERS.map((parameter) => `wander ${parameter}`)],
  ["folds", Object.keys(FOLDS).map((law) => `law ${law}`)],
  ["actions", COMMANDS],
];
const ALL_TARGETS = new Set(TARGET_COLUMNS.flatMap(([, targets]) => targets));

export const HEADER = `# alchiviz midi: one binding per line.
#   cc 5 = speed              a control change drives a slider
#   note 41 = stage fold      a pad flips a switch
#   note 50 = law rings       a pad picks one of the folds
#   ch 8 cc 5 = blur          "ch" pins the channel, 0 to 15; without it
#                             every channel is accepted
#   cc 20 = speed             two lines on one control are a macro: that
#   cc 20 = blur              control then moves both targets
`;

export const targetName = (target: string) => target.split(" ").at(-1) ?? target;
export const isContinuous = (target: string) => !target.includes(" ") && !COMMANDS.includes(target);
export const defaultMode = (target: string) => (isContinuous(target) ? "absolute" : "latch");

export function signatureLabel({ kind, channel, control }: Signature): string {
  return channel === null ? `${kind} ${control}` : `ch ${channel} ${kind} ${control}`;
}

const sameSignature = (left: Signature, right: Signature) =>
  left.kind === right.kind && left.channel === right.channel && left.control === right.control;

const matches = (signature: Signature, message: Message) =>
  signature.kind === message.kind &&
  signature.control === message.control &&
  (signature.channel === null || signature.channel === message.channel);

// Channel voice messages only: control changes and notes. A note-off reads as a note at zero.
export function parseMessage(bytes: number[]): Message | null {
  if (bytes.length < MESSAGE_BYTES || bytes[1] > DATA_MAX || bytes[2] > DATA_MAX) return null;
  const status = bytes[0] & KIND_MASK;
  if (status !== NOTE_OFF && status !== NOTE_ON && status !== CONTROL_CHANGE) return null;
  return {
    kind: status === CONTROL_CHANGE ? "cc" : "note",
    channel: bytes[0] & CHANNEL_MASK,
    control: bytes[1],
    value: status === NOTE_OFF ? 0 : bytes[2],
  };
}

export const newBinding = (signature: Signature, target: string, mode: Mode): Binding => ({ signature, target, mode, lastMs: -Infinity, lit: null });

export class Bindings {
  list: Binding[] = [];
  lightsName: string | null = null;

  // A learned binding: one control and one target each, so a rebind replaces instead of stacking.
  assign(binding: Binding) {
    this.removeTarget(binding.target);
    this.list = this.list.filter((other) => !sameSignature(other.signature, binding.signature));
    this.list.push(binding);
  }

  removeTarget(target: string) {
    this.list = this.list.filter((binding) => binding.target !== target);
  }

  forTarget(target: string) {
    return this.list.find((binding) => binding.target === target);
  }

  text(): string {
    const lights = this.lightsName ? `lights ${this.lightsName}\n` : "";
    const lines = this.list.map((binding) => `${signatureLabel(binding.signature)} = ${binding.target} ${binding.mode}\n`);
    return HEADER + lights + lines.join("");
  }

  // Two lines on one control are a macro, so nothing is deduplicated.
  static parse(text: string): Bindings {
    const bindings = new Bindings();
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (line === "" || line.startsWith("#")) continue;
      if (line.startsWith("lights ")) bindings.lightsName = line.slice("lights ".length).trim() || null;
      else {
        const binding = parseLine(line);
        if (binding) bindings.list.push(binding);
      }
    }
    return bindings;
  }
}

// `[ch <n>] (cc|note) <n> = <target> [absolute|latch|toggle]`
export function parseLine(line: string): Binding | null {
  const code = line.split("#")[0];
  const split = code.indexOf("=");
  if (split < 0) return null;
  const signature = parseSignature(words(code.slice(0, split)));
  const right = words(code.slice(split + 1));
  const prefixed = ["stage", "wander", "law"].includes(right[0]);
  const target = prefixed ? `${right[0]} ${right[1]}` : right[0];
  if (!signature || !ALL_TARGETS.has(target)) return null;
  const named = right[prefixed ? 2 : 1];
  const mode: Mode = isContinuous(target) ? "absolute" : isMode(named) ? named : "latch";
  return newBinding(signature, target, mode);
}

function parseSignature(tokens: string[]): Signature | null {
  let kind: Signature["kind"] = "cc";
  let channel: number | null = null;
  let control: number | null = null;
  for (let at = 0; at < tokens.length; at += 2) {
    const word = tokens[at];
    const number = /^\d+$/.test(tokens[at + 1] ?? "") ? Number(tokens[at + 1]) : NaN;
    if (word === "ch" && number <= CHANNEL_MAX) channel = number;
    else if ((word === "cc" || word === "note") && number <= DATA_MAX) {
      kind = word;
      control = number;
    } else return null;
  }
  return control === null ? null : { kind, channel, control };
}

const words = (text: string) => text.split(/\s+/).filter(Boolean);

// Apply one message to every binding that listens to it; `sink` is the app state the panel also writes.
export function apply(bindings: Bindings, message: Message, sink: Sink, nowMs: number): boolean {
  let changed = false;
  for (const binding of bindings.list) {
    if (!matches(binding.signature, message)) continue;
    let on = message.value >= ON_THRESHOLD;
    if (binding.mode !== "absolute") {
      const pressed = binding.mode === "toggle" || nowMs - binding.lastMs >= PRESS_GAP_MS;
      binding.lastMs = nowMs;
      if (!pressed) continue;
      on = !switched(binding.target, sink);
    }
    if (write(binding, message.value, sink, on)) changed = true;
  }
  return changed;
}

function write({ target, mode }: Binding, value: number, sink: Sink, on: boolean): boolean {
  const [head, name] = target.split(" ");
  if (target === "intensity") sink.intensity = value / DATA_MAX;
  else if (COMMANDS.includes(target)) {
    // A toggle pad alternates 127 and 0, so each of its messages is a press.
    if (mode !== "toggle" && value < ON_THRESHOLD) return false;
    sink.commands.add(target);
  } else if (!name) {
    if (isParameter(target)) sink.sliders[target] = trackValue(tracks[target], value / DATA_MAX);
  } else if (head === "wander") on ? sink.wandering.add(name) : sink.wandering.delete(name);
  else if (head === "stage" && isStage(name)) sink.toggles[name] = on;
  else if (isFold(name)) sink.fold = name;
  return true;
}

function switched(target: string, sink: Sink): boolean {
  const [head, name] = target.split(" ");
  if (head === "wander") return sink.wandering.has(name);
  if (head === "stage") return isStage(name) && sink.toggles[name];
  if (head === "law") return sink.fold === name;
  return false;
}

// The light a binding's control should show, or null for a control with no state to show.
export function colourOf(binding: Binding, sink: Sink): "lit" | "off" | null {
  if (isContinuous(binding.target) || COMMANDS.includes(binding.target)) return null;
  return switched(binding.target, sink) ? "lit" : "off";
}

export function configFile(name: string, environment: NodeJS.ProcessEnv = process.env): string | null {
  if (environment.XDG_CONFIG_HOME) return join(environment.XDG_CONFIG_HOME, "alchiviz", name);
  return environment.HOME ? join(environment.HOME, ".config", "alchiviz", name) : null;
}

export function loadBindings(path: string): Bindings {
  try {
    return Bindings.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return new Bindings();
    throw error;
  }
}

// Atomic, so a crash mid-write cannot truncate the bindings.
export function saveBindings(path: string, bindings: Bindings): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, bindings.text());
  renameSync(temporary, path);
}

// The bindings, the learn state and the lights, driven once per frame.
export class MidiSession {
  learn: string | null = null;
  last: Message | null = null;
  status: string | null = null;
  lightsDueMs = 0;
  controller: Controller | null;
  path: string | null;
  bindings: Bindings;

  constructor(controller: Controller | null, path: string | null) {
    this.controller = controller;
    this.path = path;
    this.bindings = path ? loadBindings(path) : new Bindings();
    if (!path) this.status = "no config directory: set HOME or XDG_CONFIG_HOME";
    controller?.prefer(this.bindings.lightsName);
  }

  poll(sink: Sink, nowMs: number): void {
    const controller = this.controller;
    if (!controller) return;
    for (let message = controller.next(); message; message = controller.next()) this.receive(message, sink, nowMs);
    this.syncLights(sink, nowMs, false);
    // Remember the device the lights reached, so the next run starts on it.
    if (controller.destination && this.bindings.lightsName !== controller.destination) {
      this.bindings.lightsName = controller.destination;
      this.save();
    }
    // The controller repaints a pressed pad's own light, so the state is written again once it settles.
    if (this.lightsDueMs && nowMs >= this.lightsDueMs) {
      this.lightsDueMs = 0;
      this.syncLights(sink, nowMs, true);
    }
  }

  receive(message: Message, sink: Sink, nowMs: number): void {
    // A light carries the same bytes as a press; its echo is not one.
    if (this.controller?.isEcho(message, nowMs)) return;
    this.last = message;
    if (this.learn) {
      const { kind, channel, control } = message;
      this.bindings.assign(newBinding({ kind, channel, control }, this.learn, defaultMode(this.learn)));
      this.learn = null;
      this.save();
      return;
    }
    apply(this.bindings, message, sink, nowMs);
    this.lightsDueMs = nowMs + LIGHTS_SETTLE_MS;
  }

  syncLights(sink: Sink, nowMs: number, everywhere: boolean): void {
    for (const binding of this.bindings.list) {
      const colour = colourOf(binding, sink);
      if (colour === null || (!everywhere && binding.lit === colour)) continue;
      if (this.controller?.send(binding.signature, colour, nowMs)) binding.lit = colour;
    }
  }

  toggleMode(binding: Binding): void {
    binding.mode = binding.mode === "toggle" ? "latch" : "toggle";
    this.save();
  }

  clear(target: string): void {
    this.bindings.removeTarget(target);
    this.save();
  }

  save(): void {
    if (!this.path) return;
    try {
      saveBindings(this.path, this.bindings);
      this.status = null;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`cannot save midi bindings: ${detail}`);
      this.status = "could not write the midi config";
    }
  }
}

// Every MIDI source, opened at once, and one output for the lights.
export class Controller {
  queue: { message: Message; origin: string }[] = [];
  inputs: MidiInput[] = [];
  sources: string[] = [];
  recent: { control: number; value: number; atMs: number }[] = [];
  origin: string | null = null;
  destination: string | null = null;
  wanted: string | null = null;
  resolveTriedMs = -Infinity;
  output: MidiOutput;

  constructor({ Input, Output }: { Input: typeof MidiInput; Output: typeof MidiOutput }) {
    Input.getPortNames().forEach((name, index) => {
      const input = new Input();
      input.on("message", (_delta, bytes) => {
        const message = parseMessage(bytes);
        if (message) this.queue.push({ message, origin: name });
      });
      input.openPort(index);
      this.inputs.push(input);
      this.sources.push(name);
    });
    this.output = new Output();
  }

  next(): Message | null {
    const entry = this.queue.shift();
    if (!entry) return null;
    // A different device is playing: its pair takes the lights.
    if (entry.origin !== this.origin) this.destination = null;
    this.origin = entry.origin;
    return entry.message;
  }

  deviceName(): string {
    if (this.origin) return this.origin;
    return this.sources.length ? "waiting for a message" : "no controller";
  }

  // Whether a message is the controller repeating a light this app wrote.
  isEcho(message: Message, nowMs: number): boolean {
    return this.recent.some(
      (sent) => nowMs - sent.atMs <= ECHO_WINDOW_MS && sent.control === message.control && sent.value === message.value,
    );
  }

  prefer(name: string | null): void {
    if (name && name !== this.wanted) {
      this.wanted = name;
      this.destination = null;
    }
  }

  // Returns false when there is nowhere to send, so the caller does not remember a light it never set.
  send(signature: Signature, colour: "lit" | "off", nowMs: number): boolean {
    if (this.destination === null && nowMs - this.resolveTriedMs >= RESOLVE_RETRY_MS) {
      this.resolveTriedMs = nowMs;
      this.resolve();
    }
    if (this.destination === null) return false;
    const status = signature.kind === "cc" ? CONTROL_CHANGE : NOTE_ON | (signature.channel ?? 0);
    const value = COLOUR_VALUE[colour];
    this.output.sendMessage([status, signature.control, value]);
    this.recent = [...this.recent.slice(1 - RECENT_LIGHTS), { control: signature.control, value, atMs: nowMs }];
    return true;
  }

  // The named destination, else the one sharing the longest name prefix with the playing source.
  resolve(): void {
    const names = Array.from({ length: this.output.getPortCount() }, (_, index) => this.output.getPortName(index));
    let best = this.wanted === null ? -1 : names.indexOf(this.wanted);
    if (best < 0) {
      let bestShared = MIN_SHARED_PREFIX;
      const origins = this.origin ? [this.origin] : this.sources;
      names.forEach((name, index) => {
        for (const origin of origins) {
          const shared = commonPrefix(origin, name);
          if (shared > bestShared) [bestShared, best] = [shared, index];
        }
      });
    }
    if (best < 0) return;
    if (this.output.isPortOpen()) this.output.closePort();
    this.output.openPort(best);
    this.destination = names[best];
  }

  close() {
    for (const input of this.inputs) input.closePort();
    if (this.output.isPortOpen()) this.output.closePort();
  }
}

function commonPrefix(left: string, right: string): number {
  let shared = 0;
  while (shared < left.length && left[shared] === right[shared]) shared++;
  return shared;
}
