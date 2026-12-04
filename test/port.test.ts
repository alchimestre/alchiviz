import assert from "node:assert/strict";
import test from "node:test";
import { prepareShader } from "@vgpu/wgsl/prepare";
import { effect, frame, init, sampler, target, texture } from "vgpu/mock";
import { Glow } from "../src/glow.ts";
import { Agc, Ring } from "../src/signal.ts";
import { BAR_FLOATS, MAX_BARS, terrainBars } from "../src/wave.ts";
import { Resampler } from "../desktop/capture.ts";
import { type FoldName, Clock, FOLDS, GLOW_PER_SHINE, beat, defaultSliders, defaultToggles, seeded, uniforms } from "../src/fold.ts";
import { FOLD_WGSL } from "../src/shader.ts";
import { Bindings, Controller, PRESS_GAP_MS, type Sink, apply, parseLine, parseMessage } from "../src/midi.ts";

test("splitmix64 matches the reference output for seed 0", () => {
  assert.equal(seeded(0), 0xe220a8397b1dcdafn);
});

test("zero kick amount removes bass modulation", () => {
  for (const low of [0, 0.25, 0.75, 1]) assert.deepEqual(beat(low, 1, 0, true), beat(low, 1, 1, false));
});

test("automatic gain lifts a quiet tone toward the target", () => {
  const agc = new Agc();
  const rate = 48_000;
  let peak = 0;
  for (let at = 0; at < rate; at++) peak = Math.max(peak, Math.abs(agc.process(0.01 * Math.sin((2 * Math.PI * 440 * at) / rate), rate)));
  assert.ok(peak > 0.15 && peak <= 1, `peak ${peak}`);
});

test("a loud capture yields bars inside the picture, silence yields none", () => {
  const [width, height] = [320, 180];
  const bars = new Float32Array(MAX_BARS * BAR_FLOATS);
  const options = { hue: 0, gate: 0, phase: 0 };
  assert.equal(terrainBars(bars, width, height, new Ring(48_000), options), 0);
  const ring = new Ring(48_000);
  for (let at = 0; at < 48_000; at++) ring.push(Math.sin(at / 20));
  const count = terrainBars(bars, width, height, ring, options);
  assert.ok(count > 10);
  for (let at = 0; at < count * BAR_FLOATS; at += BAR_FLOATS) {
    const [, top, , barHeight] = bars.subarray(at, at + BAR_FLOATS);
    assert.ok(top >= 0 && top + barHeight <= height);
  }
});

test("the tap resampler turns one second at 44.1 kHz into one second at 48 kHz", () => {
  const [from, to] = [44_100, 48_000];
  const resampler = new Resampler(from, to);
  const out: number[] = [];
  for (let at = 0; at < from; at++) resampler.push(at / from, (sample) => out.push(sample));
  assert.ok(Math.abs(out.length - to) <= 1);
  assert.ok(out.every((sample, at) => at === 0 || sample >= out[at - 1]));
});

test("the fold shader binds and draws every mapping", async () => {
  const gpu = await init();
  try {
    const fold = effect(gpu, prepareShader(FOLD_WGSL));
    const picture = texture(gpu, { kind: "2d", size: [8, 8], format: "rgba8unorm", usage: ["texture_binding", "copy_dst"] });
    const output = target(gpu, { size: [8, 8], format: "rgba8unorm" });
    fold.set({ picture, picked: sampler(gpu) });
    const kinds = Object.keys(FOLDS) as FoldName[];
    for (const kind of kinds) {
      const shape = { fold: kind, ringCount: 1.375, heart: 0, pump: 1, mirrors: defaultSliders().mirror, shimmer: defaultSliders().shine };
      fold.set({ u: uniforms({ size: [8, 8], canvas: [8, 8], clock: new Clock(), shape, toggles: defaultToggles() }) });
      fold.draw(output);
    }
    await gpu.settled();
  } finally {
    gpu.dispose();
  }
});

test("the glow chain binds and draws, on and off", async () => {
  const gpu = await init();
  try {
    const glow = new Glow(gpu);
    const fold = effect(gpu, prepareShader(FOLD_WGSL));
    const picture = texture(gpu, { kind: "2d", size: [8, 8], format: "rgba8unorm", usage: ["texture_binding", "copy_dst"] });
    const output = target(gpu, { size: [8, 8], format: "rgba8unorm" });
    const shape = { fold: "tunnel" as const, ringCount: 1.375, heart: 0, pump: 1, mirrors: defaultSliders().mirror, shimmer: defaultSliders().shine };
    fold.set({ picture, picked: sampler(gpu), u: uniforms({ size: [8, 8], canvas: [8, 8], clock: new Clock(), shape, toggles: defaultToggles() }) });
    for (const strength of [0, defaultSliders().shine * GLOW_PER_SHINE]) frame(gpu, (current) => glow.draw(current, output, fold, strength));
    assert.deepEqual(glow.far[1].size, [2, 2]);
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
  const text = "lights LCXL3 DAW\nch 2 note 41 = stage spin toggle\ncc 5 = speed\ncc 5 = wander gate latch\n";
  const reloaded = Bindings.parse(Bindings.parse(text).text());
  assert.equal(reloaded.lightsName, "LCXL3 DAW");
  assert.deepEqual(
    reloaded.list.map(({ signature, target, mode }) => [signature, target, mode]),
    [
      [{ kind: "note", channel: 2, control: 41 }, "stage spin", "toggle"],
      [{ kind: "cc", channel: null, control: 5 }, "speed", "absolute"],
      [{ kind: "cc", channel: null, control: 5 }, "wander gate", "latch"],
    ],
  );
  assert.equal(parseLine("cc 5 = nonsense"), null);
});

test("a controller's lights go to the destination sharing its source's name", () => {
  const sent: [string, number[]][] = [];
  let receive: (bytes: number[], origin: string) => void = () => {};
  const controller = new Controller({
    sources: () => ["LCXL3 1 MIDI Out", "TRAKTOR X1 MK3"],
    destinations: () => ["TRAKTOR X1 MK3", "LCXL3 1 MIDI In"],
    listen: (handler) => (receive = handler),
    send: (destination, bytes) => {
      sent.push([destination, bytes]);
      return true;
    },
  });
  receive([CONTROL_CHANGE, 5, PRESSED], "LCXL3 1 MIDI Out");
  assert.deepEqual(controller.next(), { kind: "cc", channel: 0, control: 5, value: PRESSED });
  assert.ok(controller.send({ kind: "note", channel: 0, control: 41 }, "lit", 0));
  assert.equal(sent[0][0], "LCXL3 1 MIDI In");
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
