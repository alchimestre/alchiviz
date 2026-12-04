// What the browser and the desktop app share: the state, its timing, and the frame drawn from it.
import { type Draw, type Effect, type Frame, type Gpu, type StorageBuffer, type Target, draw, effect, sampler, storage, target } from "vgpu";
import { prepareShader } from "@vgpu/wgsl/prepare";
import { Levels, SAMPLE_RATE, column, type Ring } from "./signal.ts";
import { BACKGROUND, BAR_FLOATS, MAX_BARS, terrainBars } from "./wave.ts";
import { Glow } from "./glow.ts";
import {
  type Sliders, Clock, DEFAULT_WANDER_INTENSITY, GLOW_PER_SHINE, applyWander, beat, defaultSliders, defaultToggles, foldShape, mood, uniforms,
} from "./fold.ts";
import { FOLD_WGSL } from "./shader.ts";
import type { Sink } from "./midi.ts";

const BYTES_PER_FLOAT = 4;
const CORNERS = 6;
const CHANNEL_MAX = 0xff;
const LEVEL_WINDOW_MIN = 64;
const LEVEL_WINDOW_FPS = 60;

export type AppState = Sink & { animated: Sliders; levels: Levels; clock: Clock; elapsed: number; base: [number, number] | null };

const TERRAIN_WGSL = /* wgsl */ `
struct Bar { rect: vec4f, colour: vec4f }
struct View { size: vec2f }
@group(0) @binding(0) var<storage, read> bars: array<Bar>;
@group(0) @binding(1) var<uniform> view: View;
struct Out { @builtin(position) position: vec4f, @location(0) colour: vec3f }

@vertex fn vs_main(@builtin(vertex_index) corner: u32, @builtin(instance_index) index: u32) -> Out {
  let corners = array<vec2f, 6>(vec2f(0, 0), vec2f(1, 0), vec2f(0, 1), vec2f(0, 1), vec2f(1, 0), vec2f(1, 1));
  let bar = bars[index];
  let pixel = bar.rect.xy + corners[corner] * bar.rect.zw;
  var out: Out;
  out.position = vec4f(pixel.x / view.size.x * 2.0 - 1.0, 1.0 - pixel.y / view.size.y * 2.0, 0.0, 1.0);
  out.colour = bar.colour.rgb;
  return out;
}

@fragment fn fs_main(@location(0) colour: vec3f) -> @location(0) vec4f {
  return vec4f(colour, 1.0);
}`;

export const createState = (): AppState => ({
  levels: new Levels(),
  clock: new Clock(),
  sliders: defaultSliders(),
  toggles: defaultToggles(),
  wandering: new Set(["window"]),
  intensity: DEFAULT_WANDER_INTENSITY,
  animated: defaultSliders(),
  fold: "tunnel",
  commands: new Set(),
  elapsed: 0,
  base: null,
});

export function advance(state: AppState, step: number): void {
  state.elapsed += step;
  Object.assign(state.animated, applyWander(state.sliders, state.wandering, state.intensity, state.elapsed));
  const { animated, levels, toggles } = state;
  const pace = beat(levels.lowLevel, levels.kick, animated.kick, toggles.kick).pace;
  state.clock.advance(step * animated.speed * pace, mood(state.elapsed));
}

export function follow(state: AppState, ring: Ring, step: number): void {
  const samples = ring.newest();
  if (samples.length === 0) {
    state.levels.silence(step);
    return;
  }
  const tail = Math.min(samples.length, Math.floor(Math.max(LEVEL_WINDOW_MIN, SAMPLE_RATE / LEVEL_WINDOW_FPS)));
  state.levels.update(column(ring, samples.length - tail, samples.length, 0), step);
}

// The terrain as GPU-filled bars, folded and glowed on the GPU.
export class Renderer {
  gpu: Gpu;
  fold: Effect;
  glow: Glow;
  terrain: Draw;
  bars = new Float32Array(MAX_BARS * BAR_FLOATS);
  barBuffer: StorageBuffer;
  picture: Target | null = null;

  constructor(gpu: Gpu) {
    this.gpu = gpu;
    this.fold = effect(gpu, prepareShader(FOLD_WGSL), { label: "fold" });
    this.fold.set({ picked: sampler(gpu, { minFilter: "linear", magFilter: "linear" }) });
    this.glow = new Glow(gpu);
    this.barBuffer = storage(gpu, this.bars.byteLength, "read");
    this.terrain = draw(gpu, { shader: prepareShader(TERRAIN_WGSL), vertices: CORNERS, label: "terrain" });
    this.terrain.set({ bars: this.barBuffer });
  }

  draw(frame: Frame, output: Target, state: AppState, ring: Ring): void {
    const [width, height] = output.size;
    if (width === 0 || height === 0) return;
    const picture = this.sized(width, height);
    const { colour, gate } = state.animated;
    const count = terrainBars(this.bars, width, height, ring, { hue: colour, gate, phase: state.clock.turn });
    this.barBuffer.write(this.bars.subarray(0, count * BAR_FLOATS));
    this.terrain.set({ view: { size: [width, height] } });
    frame.pass(picture, (pass) => count > 0 && pass.draw(this.terrain, { instances: count }));
    // The fold's virtual canvas keeps the first size, so a resize reveals more tunnel.
    state.base ??= [width, height];
    const { scale, shape } = foldShape(state);
    const canvas = state.base.map((side) => side * scale);
    this.fold.set({ picture, u: uniforms({ size: [width, height], canvas, clock: state.clock, shape, toggles: state.toggles }) });
    this.glow.draw(frame, output, this.fold, state.animated.shine * GLOW_PER_SHINE);
  }

  sized(width: number, height: number): Target {
    const clearColor = [...BACKGROUND.map((channel) => channel / CHANNEL_MAX), 1] as [number, number, number, number];
    this.picture ??= target(this.gpu, { size: [width, height], format: "rgba8unorm", clearColor, label: "terrain" });
    if (this.picture.size[0] !== width || this.picture.size[1] !== height) this.picture.resize([width, height]);
    return this.picture;
  }
}
