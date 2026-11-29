// The recording device, switchable at runtime, feeding the sample ring.
import { Agc, Ring } from "./signal.ts";

export const SAMPLE_RATE = 48_000;
const STALL_MS = 2000;
const DEFAULT_DEVICE = "";
export const SYSTEM_AUDIO = "system";
// Each render quantum is copied to the main thread; the ring takes it there.
const TAP_WORKLET = `registerProcessor("tap", class extends AudioWorkletProcessor {
  process([input]) {
    if (input[0]) this.port.postMessage(input[0].slice());
    return true;
  }
});`;

export class Capture {
  ring = new Ring(SAMPLE_RATE);
  agc = new Agc();
  error: string | null = null;
  lastSampleMs = 0;
  selected = DEFAULT_DEVICE;
  devices: MediaDeviceInfo[] = [];
  context: AudioContext | null = null;
  stream: MediaStream | null = null;

  // Needs a user gesture: browsers keep an AudioContext suspended until one.
  async open(deviceId: string): Promise<void> {
    this.close();
    // Voice processing would flatten the music the picture follows.
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 };
    const stream = deviceId === SYSTEM_AUDIO
      ? await systemAudio(audio)
      : await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { ...audio, deviceId: { exact: deviceId } } : audio });
    const context = new AudioContext({ sampleRate: SAMPLE_RATE });
    const moduleUrl = URL.createObjectURL(new Blob([TAP_WORKLET], { type: "text/javascript" }));
    await context.audioWorklet.addModule(moduleUrl);
    URL.revokeObjectURL(moduleUrl);
    const tap = new AudioWorkletNode(context, "tap", { numberOfOutputs: 0 });
    tap.port.onmessage = (event: MessageEvent<Float32Array>) => this.push(event.data);
    context.createMediaStreamSource(stream).connect(tap);
    [this.stream, this.context, this.selected] = [stream, context, deviceId];
    this.ring = new Ring(SAMPLE_RATE);
    this.agc = new Agc();
    this.lastSampleMs = 0;
    // Labels stay empty until the first grant, so the list is read after it.
    this.devices = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === "audioinput");
  }

  push(samples: Float32Array): void {
    for (const sample of samples) this.ring.push(this.agc.process(sample, SAMPLE_RATE));
    if (samples.length > 0) this.lastSampleMs = performance.now();
  }

  // A loopback driver that stops feeding looks exactly like silence, so say so.
  stalled(nowMs: number): boolean {
    return this.lastSampleMs !== 0 && nowMs - this.lastSampleMs > STALL_MS;
  }

  close(): void {
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    void this.context?.close();
    this.stream = null;
    this.context = null;
  }
}

// Browsers reach the system output only through screen sharing: the picker's "share system audio" box,
// or a tab with "share tab audio". The video track is required by the API; it stays live but disabled,
// since whether audio survives stopping it is untested across browsers.
async function systemAudio(audio: MediaTrackConstraints): Promise<MediaStream> {
  // lib.dom does not list Chrome's systemAudio option yet.
  const options: DisplayMediaStreamOptions & { systemAudio: "include" } = { video: true, audio, systemAudio: "include" };
  const stream = await navigator.mediaDevices.getDisplayMedia(options);
  for (const track of stream.getVideoTracks()) track.enabled = false;
  if (stream.getAudioTracks().length === 0) {
    for (const track of stream.getTracks()) track.stop();
    throw new Error("no audio shared: tick \"share system audio\" in the picker");
  }
  return stream;
}
