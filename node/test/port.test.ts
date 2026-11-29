import assert from "node:assert/strict";
import test from "node:test";
import { prepareShader } from "@vgpu/wgsl/prepare";
import { effect, init, sampler, storage, target, texture } from "vgpu/mock";
import { Agc, Ring } from "../src/signal.ts";
import { drawSource } from "../src/wave.ts";
import { type FoldName, Clock, FractalMotion, beat, defaultSliders, defaultToggles, seeded, uniforms } from "../src/fold.ts";
import { referenceOrbits } from "../src/mandelbrot.ts";
import { FOLD_WGSL } from "../src/shader.ts";
import { Bindings, PRESS_GAP_MS, type Sink, apply, parseLine, parseMessage } from "../src/midi.ts";
import { createCanvas } from "@napi-rs/canvas";
import { Ui } from "../src/ui.ts";

test("splitmix64 matches the reference output for seed 0", () => {
  assert.equal(seeded(0), 0xe220a8397b1dcdafn);
});

test("zero kick amount removes bass modulation", () => {
  for (const low of [0, 0.25, 0.75, 1]) assert.deepEqual(beat(low, 1, 0, true), beat(low, 1, 1, false));
});

test("fractal lanes travel at a bounded rate and reach the target", () => {
  const motion = new FractalMotion();
  motion.update(0, { lanes: 0.6, kick: 0 });
  for (let frame = 0; frame < 600; frame++) motion.update(1 / 60, { lanes: 4.3, kick: 0 });
  assert.ok(motion.values);
  assert.ok(Math.abs(motion.values.lanes - 4.3) < 1e-5);
});

test("automatic gain lifts a quiet tone toward the target", () => {
  const agc = new Agc();
  const rate = 48_000;
  let peak = 0;
  for (let at = 0; at < rate; at++) peak = Math.max(peak, Math.abs(agc.process(0.01 * Math.sin((2 * Math.PI * 440 * at) / rate), rate)));
  assert.ok(peak > 0.15 && peak <= 1, `peak ${peak}`);
});

test("a loud capture paints bars over the background", () => {
  const ring = new Ring(48_000);
  for (let at = 0; at < 48_000; at++) ring.push(Math.sin(at / 20));
  const [width, height] = [320, 180];
  const pixels = new Uint8Array(width * height * 4);
  drawSource(pixels, width, height, ring, { hue: 0, blur: 0, gate: 0, phase: 0 });
  const background = pixels.slice(0, 4).join();
  const painted = new Set();
  for (let at = 0; at < pixels.length; at += 4) painted.add(pixels.slice(at, at + 4).join());
  painted.delete(background);
  assert.ok(painted.size > 10);
});

test("the fold shader binds and draws every mapping", async () => {
  const gpu = await init();
  try {
    const fold = effect(gpu, prepareShader(FOLD_WGSL));
    const picture = texture(gpu, { kind: "2d", size: [8, 8], format: "rgba8unorm", usage: ["texture_binding", "copy_dst"] });
    const output = target(gpu, { size: [8, 8], format: "rgba8unorm" });
    const orbits = referenceOrbits();
    const orbitBuffer = storage(gpu, orbits.byteLength, "read");
    orbitBuffer.write(orbits);
    fold.set({ picture, overlay: picture, picked: sampler(gpu), orbits: orbitBuffer });
    const kinds: FoldName[] = ["tunnel", "rings", "mandelbrot"];
    for (const kind of kinds) {
      const shape = { fold: kind, ringCount: 1.375, heart: 0, pump: 1, mirrors: defaultSliders().mirror };
      fold.set({ u: uniforms({ size: [8, 8], canvas: [8, 8], clock: new Clock(), shape, toggles: defaultToggles() }) });
      fold.draw(output);
    }
    await gpu.settled();
  } finally {
    gpu.dispose();
  }
});

const sink = (): Sink => ({
  sliders: defaultSliders(),
  intensity: 0,
  wandering: new Set(),
  toggles: defaultToggles(),
  fold: "tunnel",
  commands: new Set(),
});
const NOTE_ON = 0x90;
const NOTE_OFF = 0x80;
const CONTROL_CHANGE = 0xb0;
const PRESSED = 127;

test("midi.conf lines survive a save and reload", () => {
  const text = "lights LCXL3 DAW\nch 2 note 41 = stage spin toggle\ncc 5 = speed\ncc 5 = wander blur latch\n";
  const reloaded = Bindings.parse(Bindings.parse(text).text());
  assert.equal(reloaded.lightsName, "LCXL3 DAW");
  assert.deepEqual(
    reloaded.list.map(({ signature, target, mode }) => [signature, target, mode]),
    [
      [{ kind: "note", channel: 2, control: 41 }, "stage spin", "toggle"],
      [{ kind: "cc", channel: null, control: 5 }, "speed", "absolute"],
      [{ kind: "cc", channel: null, control: 5 }, "wander blur", "latch"],
    ],
  );
  assert.equal(parseLine("cc 5 = nonsense"), null);
});

test("a latch pad flips once per press, ignoring its release", () => {
  const bindings = Bindings.parse("note 41 = stage spin latch");
  const state = sink();
  const press = parseMessage([NOTE_ON, 41, PRESSED]);
  assert.ok(press);
  const release = parseMessage([NOTE_OFF, 41, 0]);
  assert.ok(release);
  assert.equal(release.value, 0);
  apply(bindings, press, state, 0);
  apply(bindings, release, state, PRESS_GAP_MS / 2);
  assert.equal(state.toggles.spin, false);
  apply(bindings, press, state, PRESS_GAP_MS * 4);
  assert.equal(state.toggles.spin, true);
});

test("one knob drives a slider and the master intensity at once", () => {
  const bindings = Bindings.parse("cc 20 = mirror\ncc 20 = intensity");
  const state = sink();
  const knob = parseMessage([CONTROL_CHANGE, 20, PRESSED]);
  assert.ok(knob);
  apply(bindings, knob, state, 0);
  assert.equal(state.sliders.mirror, 32);
  assert.equal(state.intensity, 1);
});

test("clicking a menu's own button closes the open menu", () => {
  const ui = new Ui();
  const context = createCanvas(200, 200).getContext("2d");
  const button = { x: 0, y: 0, w: 40, h: 20 };
  const menu = { x: 0, y: 20, w: 100, h: 100 };
  const clickButton = () => {
    ui.press(10, 10);
    ui.release();
    ui.begin(context);
    if (ui.button(button, "midi")) ui.open("midi", menu);
  };
  clickButton();
  assert.ok(ui.isOpen("midi"));
  clickButton();
  assert.ok(!ui.isOpen("midi"));
});
