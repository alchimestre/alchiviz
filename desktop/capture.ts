// The recording device, switchable at runtime, feeding the sample ring: the
// system output through the tap helper, or a device SDL lists.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Sdl } from "@kmamal/sdl";
import { Agc, Ring, SAMPLE_RATE } from "../src/signal.ts";

const BYTES_PER_SAMPLE = 4;
const PULL_BYTES = 8192 * BYTES_PER_SAMPLE;
const STALL_MS = 2000;
const DEFAULT_NAME = "default recording device";
const TAP_NAME = "system output";
const TAP_PATH = fileURLToPath(new URL("../build/alchiviz-tap", import.meta.url));
const LOOPBACK_MARKERS = ["eqmac", "blackhole", "loopback", "soundflower"];

type Source = { kind: "tap" } | { kind: "sdl"; device: Sdl.Audio.RecordingDevice };

export class Capture {
  rate = SAMPLE_RATE;
  lastSampleMs = 0;
  instance: Sdl.Audio.AudioRecordingInstance | null = null;
  tap: ChildProcess | null = null;
  tapBytes: Buffer[] = [];
  resampler: Resampler | null = null;
  error: string | null = null;
  buffer = Buffer.alloc(PULL_BYTES);
  samples = new Float32Array(this.buffer.buffer, this.buffer.byteOffset, PULL_BYTES / BYTES_PER_SAMPLE);
  sdl: { audio: Sdl.Audio.Module };
  sources: Source[];
  names: string[];
  selected!: number;
  ring!: Ring;
  agc!: Agc;

  // Throws when `filter` names no source.
  constructor(sdl: { audio: Sdl.Audio.Module }, filter: string | undefined) {
    this.sdl = sdl;
    const recorders = sdl.audio.devices.filter((device): device is Sdl.Audio.RecordingDevice => device.type === "recording");
    this.sources = [
      ...(existsSync(TAP_PATH) ? [{ kind: "tap" } as const] : []),
      { kind: "sdl", device: { type: "recording" } },
      ...recorders.map((device) => ({ kind: "sdl", device }) as const),
    ];
    this.names = this.sources.map((source) => (source.kind === "tap" ? TAP_NAME : source.device.name ?? DEFAULT_NAME));
    const index = filter ? this.find([filter]) : this.preferred();
    if (index < 0) throw new Error(`no recording device matches "${filter}"; try --list-devices`);
    this.select(index);
  }

  // The system output first, then an installed loopback driver, then the default device.
  preferred(): number {
    if (this.sources[0].kind === "tap") return 0;
    const loopback = this.find(LOOPBACK_MARKERS);
    return loopback >= 0 ? loopback : this.names.indexOf(DEFAULT_NAME);
  }

  find(markers: string[]): number {
    return this.names.findIndex((name) => markers.some((marker) => name.toLowerCase().includes(marker.toLowerCase())));
  }

  select(index: number): void {
    this.instance?.close();
    this.instance = null;
    this.tap?.kill();
    this.tap = null;
    this.tapBytes = [];
    this.resampler = null;
    const source = this.sources[index];
    if (source.kind === "tap") this.openTap();
    else {
      this.instance = this.sdl.audio.openDevice(source.device, { channels: 1, frequency: SAMPLE_RATE, format: "f32" });
      this.instance.play();
    }
    this.selected = index;
    this.ring = new Ring(SAMPLE_RATE);
    this.agc = new Agc();
    this.lastSampleMs = 0;
  }

  openTap(): void {
    const tap = spawn(TAP_PATH, [], { stdio: ["ignore", "pipe", "pipe"] });
    tap.stdout.on("data", (chunk: Buffer) => this.tapBytes.push(chunk));
    tap.stderr.on("data", (text: Buffer) => (this.error = text.toString().trim()));
    // A helper that cannot launch emits `error`, one that dies emits `exit`; either drops the tap once.
    const failed = (error?: Error) => {
      if (this.tap !== tap) return;
      this.tap = null;
      console.error(error?.message ?? this.error ?? "the system output tap stopped");
      this.sources.shift();
      this.names.shift();
      this.select(this.preferred());
    };
    tap.on("error", failed);
    tap.on("exit", () => failed());
    this.tap = tap;
  }

  pull(nowMs: number): void {
    if (this.tap) return this.pullTap(nowMs);
    for (;;) {
      const got = this.instance!.dequeue(this.buffer);
      const count = got / BYTES_PER_SAMPLE;
      for (let index = 0; index < count; index++) this.ring.push(this.agc.process(this.samples[index], SAMPLE_RATE));
      if (got > 0) this.lastSampleMs = nowMs;
      if (got < PULL_BYTES) return;
    }
  }

  // The first float is the tap's rate; a chunk can end mid-sample, and the partial bytes wait.
  pullTap(nowMs: number): void {
    if (this.tapBytes.length === 0) return;
    let bytes = Buffer.concat(this.tapBytes);
    if (!this.resampler) {
      if (bytes.length < BYTES_PER_SAMPLE) return;
      this.resampler = new Resampler(bytes.readFloatLE(0), SAMPLE_RATE);
      bytes = bytes.subarray(BYTES_PER_SAMPLE);
    }
    const whole = bytes.length - (bytes.length % BYTES_PER_SAMPLE);
    for (let at = 0; at < whole; at += BYTES_PER_SAMPLE) {
      this.resampler.push(bytes.readFloatLE(at), (sample) => this.ring.push(this.agc.process(sample, SAMPLE_RATE)));
    }
    this.tapBytes = whole < bytes.length ? [bytes.subarray(whole)] : [];
    this.lastSampleMs = nowMs;
  }

  // A loopback driver that stops feeding looks exactly like silence, so say so.
  // The tap sends nothing while the output is idle, so silence there is not a stall.
  stalled(nowMs: number): boolean {
    return !this.tap && this.lastSampleMs !== 0 && nowMs - this.lastSampleMs > STALL_MS;
  }

  close(): void {
    const tap = this.tap;
    this.tap = null;
    tap?.kill();
    this.instance?.close();
  }
}

// Linear interpolation from the tap's rate to the ring's, carrying the position across chunks.
export class Resampler {
  step: number;
  phase = 0;
  last = 0;

  constructor(from: number, to: number) {
    this.step = from / to;
  }

  push(sample: number, emit: (sample: number) => void): void {
    for (; this.phase < 1; this.phase += this.step) emit(this.last + (sample - this.last) * this.phase);
    this.phase -= 1;
    this.last = sample;
  }
}
