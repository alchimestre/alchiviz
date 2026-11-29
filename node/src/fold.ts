// The fold's clock, mood, slider tracks, wander and the uniforms the shader runs on.
import { clamp, smoothstep01, type Levels } from "./signal.ts";
import { CENTRES, CYCLE_SECONDS } from "./mandelbrot.ts";

export const FOLDS = { tunnel: 1, rings: 2, mandelbrot: 3 };
export type FoldName = keyof typeof FOLDS;

const RINGS_DEFAULT = 1.375;
const KICK_PUSH = 0.8;
const MANDELBROT_KICK_PUSH = 0.04;
const RING_PUSH = 1.1;
const WINDOW_PUMP = 0.12;
const PACE_LOW_GAIN = 1.4;
const PACE_LOW_OFFSET = 0.4;
const SPIN_RATE = 3;
const SPIN = 0.35;
const RING_SHIFT = 0.6;
const SPEED = 1.6;
const MIN_SWELL = 0.2;
const WANDER_PERIOD = 5.5;
const MOOD_FLIP_PERIOD = 6.5;
const MOOD_PHASE = 0.7;
const PHASE_SPACING = 71.3;
const MAXIMUM_EXCURSION = 0.5;
const ROUTE_SECONDS = CYCLE_SECONDS * CENTRES.length;
const LANE_RATE = 0.5;
const KICK_RATE = 1;
const KICK_RESPONSE = 0.35;

export const tracks = {
  speed: { min: 0.2, max: 2 },
  window: { min: 1, max: 6, geometric: true },
  lanes: { min: 0.5625, max: 4.375 },
  colour: { min: 0, max: 1 },
  blur: { min: 0, max: 1 },
  mirror: { min: 1, max: 32, whole: true },
  gate: { min: 0, max: 8 },
  kick: { min: 0, max: 1 },
};
export type Parameter = keyof typeof tracks;
export type Sliders = Record<Parameter, number>;
export const PARAMETERS = Object.keys(tracks) as Parameter[];
export const DEFAULT_WANDER_INTENSITY = 0.45;

export const defaultSliders = () => ({
  speed: 1, window: 1, lanes: RINGS_DEFAULT, colour: 0, blur: 0, mirror: 4, gate: 0, kick: 1,
});

export type Toggles = { fold: boolean; continuous: boolean; spin: boolean; mirrors: boolean; kick: boolean };
export const defaultToggles = (): Toggles => ({ fold: true, continuous: false, spin: true, mirrors: true, kick: true });

export type Stage = keyof Toggles;

type Track = { min: number; max: number; geometric?: boolean; whole?: boolean };

export function fraction(track: Track, held: number) {
  const inside = clamp(held, track.min, track.max);
  if (track.geometric) return Math.log(inside / track.min) / Math.log(track.max / track.min);
  return (inside - track.min) / (track.max - track.min);
}

export function trackValue(track: Track, position: number) {
  const at = clamp(position, 0, 1);
  if (track.geometric) return track.min * (track.max / track.min) ** at;
  const linear = track.min + at * (track.max - track.min);
  return track.whole ? Math.round(linear) : linear;
}

// Enabled sliders drift around their base position, reflected at the track ends.
export function applyWander(base: Sliders, enabled: ReadonlySet<string>, intensity: number, time: number): Sliders {
  const animated = { ...base };
  if (intensity === 0) return animated;
  PARAMETERS.forEach((parameter, index) => {
    if (!enabled.has(parameter)) return;
    const track = tracks[parameter];
    const offset = wander(time + index * PHASE_SPACING, intensity * MAXIMUM_EXCURSION);
    const position = Math.abs(fraction(track, base[parameter]) + offset);
    animated[parameter] = trackValue(track, position > 1 ? 2 - position : position);
  });
  return animated;
}

function wander(time: number, limit: number) {
  const steps = time / WANDER_PERIOD;
  const epoch = Math.floor(steps);
  const eased = smoothstep01(steps - epoch);
  const from = wanderGoal(epoch);
  return limit * (from + (wanderGoal(epoch + 1) - from) * eased);
}

const MANTISSA_SHIFT = 11n;
const MANTISSA_SCALE = 2 ** 53;
const wanderGoal = (epoch: number) => (Number(seeded(epoch) >> MANTISSA_SHIFT) / MANTISSA_SCALE) * 2 - 1;

// Splitmix64 over the epoch.
export function seeded(epoch: number) {
  const u64 = (value: bigint) => BigInt.asUintN(64, value);
  let z = u64(BigInt(epoch) + 0x9e3779b97f4a7c15n);
  z = u64((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
  z = u64((z ^ (z >> 27n)) * 0x94d049bb133111ebn);
  return z ^ (z >> 31n);
}

export function mood(time: number) {
  const rate = 1.05 + 0.2 * Math.sin(time * 0.37 + MOOD_PHASE) + 0.05 * Math.sin(time * 0.11 + MOOD_PHASE * 1.9);
  const flip = (seeded(Math.floor(time / MOOD_FLIP_PERIOD)) & 1n) === 0n ? 1 : -1;
  return { rate, spin: flip * (0.35 + 0.2 * Math.sin(time * 0.23 + MOOD_PHASE)) };
}

// Mood scales the step, never the elapsed time, so the phase never jumps.
export class Clock {
  rush = 0;
  turn = 0;

  advance(seconds: number, moodAt: { rate: number; spin: number }) {
    this.rush += seconds * moodAt.rate;
    this.turn += seconds * moodAt.spin;
  }
}

export function beat(low: number, kick: number, amount: number, enabled: boolean) {
  if (!enabled) return { rings: 0, pump: 0, pace: 1 };
  return {
    rings: RING_PUSH * low * amount,
    pump: kick * WINDOW_PUMP * amount,
    pace: 1 + (PACE_LOW_GAIN * low - PACE_LOW_OFFSET) * amount,
  };
}

type Motion = { lanes: number; kick: number };

// Lane and kick motion while mandelbrot runs, bounded per second.
export class FractalMotion {
  values: Motion | null = null;

  update(seconds: number, goal: Motion | null) {
    if (!goal) {
      this.values = null;
      return;
    }
    const previous = this.values ?? { lanes: goal.lanes, kick: 0 };
    const easedKick = goal.kick + (previous.kick - goal.kick) * Math.exp(-seconds / KICK_RESPONSE);
    this.values = {
      lanes: approach(previous.lanes, goal.lanes, LANE_RATE * seconds),
      kick: approach(previous.kick, easedKick, KICK_RATE * seconds),
    };
  }
}

const approach = (previous: number, target: number, limit: number) => previous + clamp(target - previous, -limit, limit);

const zoomPhase = (rush: number) => (((rush % ROUTE_SECONDS) + ROUTE_SECONDS) % ROUTE_SECONDS) / CYCLE_SECONDS;
const FLAT = 0;

type Shape = { fold: FoldName; ringCount: number; heart: number; pump: number; mirrors: number };

type UniformInput = {
  size: [number, number];
  canvas: number[];
  clock: Clock;
  shape: Shape;
  toggles: Toggles;
};

// The shader's uniforms, with switched-off stages flattened out.
export function uniforms({ size, canvas, clock, shape, toggles }: UniformInput) {
  const spinning = toggles.spin;
  const pushing = toggles.kick;
  const kickPush = shape.fold === "mandelbrot" ? MANDELBROT_KICK_PUSH : KICK_PUSH;
  return {
    size,
    canvas,
    ring_count: shape.ringCount,
    heart: pushing ? shape.heart : 0,
    kick_push: pushing ? kickPush * shape.pump : 0,
    mirrors: toggles.mirrors ? shape.mirrors : 1,
    rush_phase: clock.rush * SPEED,
    turn_phase: spinning ? clock.turn * SPEED : 0,
    spin_rate: spinning ? SPIN_RATE : 0,
    spin: toggles.continuous ? 0 : SPIN,
    ring_shift: RING_SHIFT,
    fold_kind: toggles.fold ? FOLDS[shape.fold] : FLAT,
    continuous: toggles.continuous ? 1 : 0,
    zoom_phase: zoomPhase(clock.rush),
  };
}

type ShapeInput = { fold: FoldName; animated: Sliders; levels: Levels; fractal: FractalMotion; toggles: Toggles };

// The virtual canvas the fold is laid out on: the first window size, scaled.
export function foldShape({ fold, animated, levels, fractal, toggles }: ShapeInput) {
  const kicked = beat(levels.lowLevel, levels.kick, animated.kick, toggles.kick);
  const motion = fractal.values;
  const swell = motion ? 1 : Math.max(MIN_SWELL, 1 + kicked.pump);
  return {
    scale: animated.window * swell,
    shape: {
      fold,
      ringCount: motion ? motion.lanes : clamp(animated.lanes + kicked.rings, tracks.lanes.min, tracks.lanes.max),
      heart: motion ? motion.kick : levels.kick,
      pump: motion ? 1 : animated.kick,
      mirrors: animated.mirror,
    },
  };
}
