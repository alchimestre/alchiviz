// The capture history the waveform is drawn from: a mirrored ring of mono
// samples and the three band envelopes, so the newest samples are always one
// contiguous slice.

export const SAMPLE_RATE = 48_000;
export const HISTORY_SECONDS = 2;

const LOW_CUTOFF = 150;
const LOW_FLOOR_CUTOFF = 30;
const MID_CUTOFF = 2000;
const LOW_STAGES = 2;

const AGC_ATTACK_SECONDS = 0.004;
const AGC_RELEASE_SECONDS = 0.35;
const AGC_TARGET = 0.3;
const AGC_CEILING = 20;
const AGC_MIN_SECONDS = 1e-4;
const AGC_SILENT_LEVEL = 1e-5;

export class Agc {
  level = 0;

  process(sample: number, rate: number): number {
    const magnitude = Math.abs(sample);
    const seconds = magnitude > this.level ? AGC_ATTACK_SECONDS : AGC_RELEASE_SECONDS;
    const follow = 1 - Math.exp(-1 / Math.max(AGC_MIN_SECONDS, seconds * rate));
    this.level += (magnitude - this.level) * follow;
    const gain = this.level > AGC_SILENT_LEVEL ? Math.min(AGC_CEILING, AGC_TARGET / this.level) : 1;
    return clamp(sample * gain, -1, 1);
  }
}

export class Ring {
  rate: number;
  capacity: number;
  samples: Float32Array;
  low: Float32Array;
  mid: Float32Array;
  high: Float32Array;
  head: number;
  written: number;
  lowCoef: number;
  lowFloorCoef: number;
  midCoef: number;
  lowState: Float64Array;
  filter: { lowFloor: number; mid: number };
  constructor(rate: number) {
    this.rate = rate;
    this.capacity = Math.max(1, Math.ceil(HISTORY_SECONDS * rate));
    this.samples = new Float32Array(this.capacity * 2);
    this.low = new Float32Array(this.capacity * 2);
    this.mid = new Float32Array(this.capacity * 2);
    this.high = new Float32Array(this.capacity * 2);
    this.head = 0;
    this.written = 0;
    this.lowCoef = onePoleCoefficient(LOW_CUTOFF, rate);
    this.lowFloorCoef = onePoleCoefficient(LOW_FLOOR_CUTOFF, rate);
    this.midCoef = onePoleCoefficient(MID_CUTOFF, rate);
    this.lowState = new Float64Array(LOW_STAGES);
    this.filter = { lowFloor: 0, mid: 0 };
  }

  push(raw: number): void {
    // One non-finite sample would poison the filters and every bar that reads them.
    const sample = Number.isFinite(raw) ? raw : 0;
    this.filter.lowFloor += (1 - this.lowFloorCoef) * (sample - this.filter.lowFloor);
    let low = sample - this.filter.lowFloor;
    for (let stage = 0; stage < LOW_STAGES; stage++) {
      this.lowState[stage] += (1 - this.lowCoef) * (low - this.lowState[stage]);
      low = this.lowState[stage];
    }
    this.filter.mid += (1 - this.midCoef) * (sample - this.filter.mid);
    const midRaw = this.filter.mid;

    const at = this.head;
    const mirror = at + this.capacity;
    this.samples[at] = this.samples[mirror] = sample;
    this.low[at] = this.low[mirror] = Math.abs(low);
    this.mid[at] = this.mid[mirror] = Math.abs(midRaw - low);
    this.high[at] = this.high[mirror] = Math.abs(sample - midRaw);

    this.head = (at + 1) % this.capacity;
    if (this.written < this.capacity) this.written++;
  }

  newest(values: Float32Array = this.samples): Float32Array {
    const end = this.head + this.capacity;
    return values.subarray(end - this.written, end);
  }
}

export const emptyColumn = () => ({ peak: 0, body: 0, low: 0, mid: 0, high: 0 });
export type Column = ReturnType<typeof emptyColumn>;

// Mean absolute level around one column's span, reaching `radius` samples past
// it on both sides so neighbouring bars average into the body.
export function column(ring: Ring, from: number, to: number, radius: number): Column {
  const samples = ring.newest();
  if (samples.length === 0) return emptyColumn();
  const start = Math.max(0, from - radius);
  const end = Math.min(samples.length, Math.max(to, from) + radius);
  if (end <= start) return emptyColumn();

  let peak = 0;
  let sum = 0;
  for (let index = start; index < end; index++) {
    const level = Math.abs(samples[index]);
    peak = Math.max(peak, level);
    sum += level;
  }

  const bandsEnd = Math.min(samples.length, Math.max(to, from));
  const hasBands = bandsEnd > from;
  return {
    peak: Math.min(1, peak),
    body: Math.min(1, sum / (end - start)),
    low: hasBands ? mean(ring.newest(ring.low), from, bandsEnd) : 0,
    mid: hasBands ? mean(ring.newest(ring.mid), from, bandsEnd) : 0,
    high: hasBands ? mean(ring.newest(ring.high), from, bandsEnd) : 0,
  };
}

const LEVEL_SECONDS = 0.1;
const REFERENCE_SECONDS = 3;
const LOW_SECONDS = 0.7;
const KICK_SECONDS = 0.35;
const SILENCE_SECONDS = 0.28;
const KICK_THRESHOLD = 1.05;
const KICK_GAIN = 4;
const DOMINANCE_START = 0.15;
const DOMINANCE_SPAN = 0.2;

// What the fold reacts to: normalised loudness, the low band alone, and a kick
// that fires when the low band jumps above its own average.
export class Levels {
  level = 0;
  lowLevel = 0;
  reference = 0.08;
  lowReference = 0.05;
  lowAverage = 0;
  kick = 0;

  update(newest: Column, dt: number): void {
    this.reference = Math.max(newest.peak, this.reference * retention(dt, REFERENCE_SECONDS));
    const relative = Math.min(1, newest.peak / this.reference);
    this.level += (relative - this.level) * (1 - retention(dt, LEVEL_SECONDS));

    this.lowReference = Math.max(newest.low, this.lowReference * retention(dt, REFERENCE_SECONDS));
    const lowRelative = Math.min(1, newest.low / this.lowReference);
    const heard = dominance(newest);
    this.lowLevel += (lowRelative * heard - this.lowLevel) * (1 - retention(dt, LEVEL_SECONDS));

    this.lowAverage += (newest.low - this.lowAverage) * (1 - retention(dt, LOW_SECONDS));
    const excess = Math.max(0, newest.low - this.lowAverage * KICK_THRESHOLD);
    this.kick = Math.max(this.kick * retention(dt, KICK_SECONDS), Math.min(1, excess * KICK_GAIN) * heard);
  }

  silence(dt: number): void {
    const keep = retention(dt, SILENCE_SECONDS);
    this.level *= keep;
    this.lowLevel *= keep;
    this.kick *= keep;
  }
}

function dominance(newest: Column): number {
  const total = newest.low + newest.mid + newest.high;
  const share = total > 0 ? newest.low / total : 0;
  return smoothstep01((share - DOMINANCE_START) / DOMINANCE_SPAN);
}

const retention = (dt: number, tau: number): number => Math.exp(-dt / tau);
const onePoleCoefficient = (cutoff: number, rate: number): number => Math.exp((-2 * Math.PI * cutoff) / rate);

function mean(values: ArrayLike<number>, from: number, to: number): number {
  let sum = 0;
  for (let index = from; index < to; index++) sum += values[index];
  return sum / (to - from);
}

export const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

export function smoothstep01(value: number): number {
  const t = clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
}
