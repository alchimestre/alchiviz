// The frame the fold samples: the capture as nested depth layers, painted
// through a heat ramp indexed by loudness, depth and column, rasterised into
// an RGBA buffer.
import { HISTORY_SECONDS, clamp, column, emptyColumn, smoothstep01, type Column, type Ring } from "./signal.ts";

const BACKGROUND = [0x0b, 0x0b, 0x12];
const WHITE = [0xff, 0xff, 0xff];
const HEAT_STOPS = [
  [0x12, 0x1b, 0x4a],
  [0x00, 0x9f, 0xd0],
  [0x2e, 0xd0, 0x6a],
  [0xff, 0xd1, 0x3a],
  [0xff, 0x45, 0x2a],
];
const COLUMNS = 240;
const LAYERS = 26;
// Baselines as a fraction of the height, top to bottom: the far layer sits highest.
const FAR_BASELINE = 0.18;
const NEAR_BASELINE = 0.88;
const MAX_SOFTEN = 24;
const NORMALISE_FLOOR = 0.08;
const BYTES_PER_PIXEL = 4;
const OPAQUE = 0xff;
const COLUMN_KEYS: readonly (keyof Column)[] = ["peak", "body", "low", "mid", "high"];

// Paints the terrain into `pixels` (RGBA, `width` x `height`, row 0 at the top).
export function drawSource(
  pixels: Uint8Array,
  width: number,
  height: number,
  ring: Ring,
  { hue, blur, gate, phase }: { hue: number; blur: number; gate: number; phase: number },
): void {
  fillRect(pixels, width, height, 0, 0, width, height, BACKGROUND);
  const stats = prepare(ring, blur, gate);

  // Far layers first, so the near ones cover them.
  for (let layer = 0; layer < LAYERS; layer++) {
    const depth = layer / (LAYERS - 1);
    const scale = 0.55 + 0.45 * depth;
    const barWidth = (width / COLUMNS) * scale;
    const inset = (width - barWidth * COLUMNS) / 2;
    const baseline = height * (FAR_BASELINE + (NEAR_BASELINE - FAR_BASELINE) * depth);
    // The far layers sit near the top; a full-height peak would leave the frame.
    const gain = Math.min(baseline, height * 0.3 * (0.65 + 0.35 * depth));
    const dim = mix(BACKGROUND, WHITE, 0.75 + 0.25 * depth);

    for (let index = 0; index < COLUMNS; index++) {
      const stat = stats[index];
      const barHeight = gain * stat.peak;
      if (barHeight < 1) continue;
      const wander = wobble(index, layer, phase) * width * 0.05 * (1 - depth);
      const left = inset + barWidth * index + wander;
      const loudness = Math.min(1, stat.peak * 0.85 + stat.high * 0.5);
      const sweep = index / COLUMNS;
      const shade = hueShift(heat(mod(loudness * 0.7 + depth * 0.2 + sweep * 0.45, 1)), hue);
      fillRect(pixels, width, height, left, baseline - barHeight, barWidth, barHeight, multiply(shade, dim));
    }
  }
}

function prepare(ring: Ring, blur: number, gate: number): Column[] {
  const stats = fill(ring);
  smooth(stats);
  soften(stats, blur);
  normalise(stats);
  compress(stats, gate);
  return stats;
}

// Pixel centres inside the rect, the way the GPU rasterises a quad.
function fillRect(
  pixels: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  w: number,
  h: number,
  [red, green, blue]: number[],
): void {
  const left = clamp(Math.ceil(x - 0.5), 0, width);
  const right = clamp(Math.ceil(x + w - 0.5), 0, width);
  const top = clamp(Math.ceil(y - 0.5), 0, height);
  const bottom = clamp(Math.ceil(y + h - 0.5), 0, height);
  for (let row = top; row < bottom; row++) {
    let at = (row * width + left) * BYTES_PER_PIXEL;
    for (let pixel = left; pixel < right; pixel++) {
      pixels[at] = red;
      pixels[at + 1] = green;
      pixels[at + 2] = blue;
      pixels[at + 3] = OPAQUE;
      at += BYTES_PER_PIXEL;
    }
  }
}

function fill(ring: Ring): Column[] {
  const stats = Array.from({ length: COLUMNS }, emptyColumn);
  const samples = ring.newest();
  if (samples.length === 0) return stats;

  const span = Math.floor(Math.max(1, HISTORY_SECONDS * ring.rate));
  // Bin on whole bars so a bar stays on the same audio between callbacks.
  const barSamples = Math.max(1, Math.floor(span / COLUMNS));
  const settled = Math.floor(samples.length / barSamples) * barSamples;
  for (let index = 0; index < COLUMNS; index++) {
    const leftAge = Math.floor((span * (COLUMNS - index)) / COLUMNS);
    const rightAge = Math.floor((span * (COLUMNS - index - 1)) / COLUMNS);
    if (rightAge >= settled) continue;
    const from = settled - Math.min(leftAge, settled);
    const to = settled - rightAge;
    const radius = Math.max(1, Math.floor((to - from) / 2));
    stats[index] = column(ring, from, Math.max(to, from + 1), radius);
  }
  return stats;
}

function smooth(stats: Column[]): void {
  let previous = stats[0];
  for (let index = 0; index < stats.length; index++) {
    const current = { ...stats[index] };
    const next = stats[Math.min(index + 1, stats.length - 1)];
    stats[index].peak = previous.peak * 0.25 + current.peak * 0.5 + next.peak * 0.25;
    stats[index].body = previous.body * 0.25 + current.body * 0.5 + next.body * 0.25;
    previous = current;
  }
}

function soften(stats: Column[], blur: number): void {
  const radius = Math.round(clamp(blur, 0, 1) * MAX_SOFTEN);
  if (radius === 0) return;
  const source = stats.map((stat) => ({ ...stat }));
  const count = radius * 2 + 1;
  for (let index = 0; index < stats.length; index++) {
    const sum = emptyColumn();
    for (let offset = -radius; offset <= radius; offset++) {
      const neighbour = source[clamp(index + offset, 0, stats.length - 1)];
      for (const key of COLUMN_KEYS) sum[key] += neighbour[key];
    }
    for (const key of COLUMN_KEYS) stats[index][key] = sum[key] / count;
  }
}

// One factor for the whole frame: a per-bar factor would flatten the envelope.
function normalise(stats: Column[]): void {
  const reference = Math.max(NORMALISE_FLOOR, ...stats.map((stat) => stat.peak));
  for (const stat of stats) {
    stat.peak = Math.min(1, stat.peak / reference);
    stat.body = Math.min(1, stat.body / reference);
  }
}

// After normalising: normalising after the gate would lift the gated columns again.
function compress(stats: Column[], cutoff: number): void {
  if (cutoff <= 0) return;
  for (const stat of stats) {
    const gain = smoothstep01(stat.peak / (2 * cutoff));
    for (const key of COLUMN_KEYS) stat[key] *= gain;
  }
}

function heat(value: number): number[] {
  const along = clamp(value, 0, 1) * (HEAT_STOPS.length - 1);
  const lower = Math.min(Math.floor(along), HEAT_STOPS.length - 2);
  return mix(HEAT_STOPS[lower], HEAT_STOPS[lower + 1], along - lower);
}

function wobble(index: number, layer: number, phase: number): number {
  const x = index * 0.13;
  const z = layer * 0.9;
  return Math.sin(x + phase * 0.9 + Math.sin(z * 1.7)) * Math.cos(z * 0.6 + x * 0.4 + phase * 0.3);
}

const multiply = (colour: number[], by: number[]): number[] => colour.map((channel, at) => Math.floor((channel * by[at]) / 255));

function mix(from: number[], to: number[], amount: number): number[] {
  const t = clamp(amount, 0, 1);
  return from.map((channel, at) => Math.trunc(channel + (to[at] - channel) * t));
}

export function hueShift([red, green, blue]: number[], turns: number): number[] {
  const [r, g, b] = [red / 255, green / 255, blue / 255];
  const high = Math.max(r, g, b);
  const span = high - Math.min(r, g, b);
  let hue = 0;
  if (span !== 0) {
    if (high === r) hue = mod((g - b) / span, 6) / 6;
    else if (high === g) hue = ((b - r) / span + 2) / 6;
    else hue = ((r - g) / span + 4) / 6;
  }
  return fromHsv(mod(hue + turns, 1), high === 0 ? 0 : span / high, high);
}

const SPECTRUM_SATURATION = 0.85;
const SPECTRUM_VALUE = 0.95;

// The hue `turns` of a full revolution at full strength: the paint for the colour bar.
export const spectrum = (turns: number): number[] => fromHsv(turns, SPECTRUM_SATURATION, SPECTRUM_VALUE);

function fromHsv(hue: number, saturation: number, value: number): number[] {
  const sector = mod(hue, 1) * 6;
  const offset = sector - Math.floor(sector);
  const low = value * (1 - saturation);
  const falling = value * (1 - saturation * offset);
  const rising = value * (1 - saturation * (1 - offset));
  const channels = [
    [value, rising, low],
    [falling, value, low],
    [low, value, rising],
    [low, falling, value],
    [rising, low, value],
    [value, low, falling],
  ][Math.floor(sector) % 6];
  return channels.map((channel) => Math.trunc(clamp(channel * 255, 0, 255)));
}

export const mod = (value: number, period: number): number => value - period * Math.floor(value / period);
