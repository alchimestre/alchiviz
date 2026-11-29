// The recording device, switchable at runtime, feeding the sample ring.
import type { Sdl } from "@kmamal/sdl";
import { Agc, Ring } from "./signal.ts";

export const SAMPLE_RATE = 48_000;
const BYTES_PER_SAMPLE = 4;
const PULL_BYTES = 8192 * BYTES_PER_SAMPLE;
const STALL_MS = 2000;
const DEFAULT_NAME = "default recording device";

export class Capture {
  rate = SAMPLE_RATE;
  lastSampleMs = 0;
  instance: Sdl.Audio.AudioRecordingInstance | null = null;
  buffer = Buffer.alloc(PULL_BYTES);
  samples = new Float32Array(this.buffer.buffer, this.buffer.byteOffset, PULL_BYTES / BYTES_PER_SAMPLE);
  sdl: { audio: Sdl.Audio.Module };
  recorders: Sdl.Audio.RecordingDevice[];
  names: string[];
  selected!: number;
  ring!: Ring;
  agc!: Agc;

  // Throws when `filter` names no recording device.
  constructor(sdl: { audio: Sdl.Audio.Module }, filter: string | undefined) {
    this.sdl = sdl;
    this.recorders = sdl.audio.devices.filter(
      (device): device is Sdl.Audio.RecordingDevice => device.type === "recording",
    );
    this.names = [DEFAULT_NAME, ...this.recorders.map((device) => device.name ?? "")];
    const wanted = filter?.toLowerCase();
    const index = wanted
      ? this.recorders.findIndex((device) => (device.name ?? "").toLowerCase().includes(wanted))
      : -1;
    if (wanted && index < 0) throw new Error(`no recording device matches "${filter}"; try --list-devices`);
    this.select(index + 1);
  }

  select(index: number): void {
    this.instance?.close();
    const device: Sdl.Audio.RecordingDevice = index === 0 ? { type: "recording" } : this.recorders[index - 1];
    this.instance = this.sdl.audio.openDevice(device, { channels: 1, frequency: SAMPLE_RATE, format: "f32" });
    this.instance.play();
    this.selected = index;
    this.ring = new Ring(SAMPLE_RATE);
    this.agc = new Agc();
    this.lastSampleMs = 0;
  }

  pull(nowMs: number): void {
    for (;;) {
      const got = this.instance!.dequeue(this.buffer);
      const count = got / BYTES_PER_SAMPLE;
      for (let index = 0; index < count; index++) this.ring.push(this.agc.process(this.samples[index], SAMPLE_RATE));
      if (got > 0) this.lastSampleMs = nowMs;
      if (got < PULL_BYTES) return;
    }
  }

  // A loopback driver that stops feeding looks exactly like silence, so say so.
  stalled(nowMs: number): boolean {
    return this.lastSampleMs !== 0 && nowMs - this.lastSampleMs > STALL_MS;
  }

  close(): void {
    this.instance?.close();
  }
}
