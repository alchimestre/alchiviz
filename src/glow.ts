// Bloom after the fold: the bright parts are blurred at half and quarter size and added back.
import { type Effect, type Frame, type Gpu, type Target, effect, sampler, target } from "vgpu";
import { prepareShader } from "@vgpu/wgsl/prepare";

const SCENE_FORMAT = "rgba16float";
const BRIGHT_THRESHOLD = 0.35;
const BRIGHT_SMOOTHING = 0.4;
const NEAR_DIVISOR = 2;
const FAR_DIVISOR = 4;
const UNSIZED: [number, number] = [1, 1];
// Half size for tight halos, quarter size for the wide glow; each pair is horizontal then vertical.
const BLURS = [
  { direction: [1, 0], radius: 1.4 },
  { direction: [0, 1], radius: 1.4 },
  { direction: [1, 0], radius: 2.2 },
  { direction: [0, 1], radius: 2.2 },
] as const;

const BRIGHT_WGSL = /* wgsl */ `
struct Bright { threshold: f32, smoothing: f32 }
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var picked: sampler;
@group(0) @binding(2) var<uniform> bright: Bright;

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let colour = textureSampleLevel(src, picked, uv, 0.0).rgb;
  let level = dot(colour, vec3f(0.2126, 0.7152, 0.0722));
  return vec4f(colour * smoothstep(bright.threshold, bright.threshold + bright.smoothing, level), 1.0);
}`;

const BLUR_WGSL = /* wgsl */ `
struct Blur { texel: vec2f, direction: vec2f, radius: f32 }
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var picked: sampler;
@group(0) @binding(2) var<uniform> blur: Blur;
const gaussian = array<f32, 5>(0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216);

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let stride = blur.texel * blur.direction * blur.radius;
  var sum = textureSampleLevel(src, picked, uv, 0.0).rgb * gaussian[0];
  for (var tap = 1; tap < 5; tap++) {
    let offset = stride * f32(tap);
    sum += (textureSampleLevel(src, picked, uv + offset, 0.0).rgb + textureSampleLevel(src, picked, uv - offset, 0.0).rgb) * gaussian[tap];
  }
  return vec4f(sum, 1.0);
}`;

const COMPOSITE_WGSL = /* wgsl */ `
struct Composite { strength: f32 }
@group(0) @binding(0) var scene: texture_2d<f32>;
@group(0) @binding(1) var near: texture_2d<f32>;
@group(0) @binding(2) var far: texture_2d<f32>;
@group(0) @binding(3) var picked: sampler;
@group(0) @binding(4) var<uniform> composite: Composite;

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let base = textureSampleLevel(scene, picked, uv, 0.0).rgb;
  let halo = 0.4 * textureSampleLevel(near, picked, uv, 0.0).rgb + 0.6 * textureSampleLevel(far, picked, uv, 0.0).rgb;
  return vec4f(base + halo * composite.strength, 1.0);
}`;

export class Glow {
  scene: Target;
  near: [Target, Target];
  far: [Target, Target];
  bright: Effect;
  blurs: Effect[];
  composite: Effect;

  constructor(gpu: Gpu) {
    const picked = sampler(gpu, { minFilter: "linear", magFilter: "linear" });
    const sized = (label: string) => target(gpu, { size: UNSIZED, format: SCENE_FORMAT, label });
    this.scene = sized("glow-scene");
    this.near = [sized("glow-near-a"), sized("glow-near-b")];
    this.far = [sized("glow-far-a"), sized("glow-far-b")];
    this.bright = effect(gpu, prepareShader(BRIGHT_WGSL), { label: "glow-bright" });
    this.bright.set({ picked, bright: { threshold: BRIGHT_THRESHOLD, smoothing: BRIGHT_SMOOTHING } });
    this.blurs = BLURS.map((_, index) => effect(gpu, prepareShader(BLUR_WGSL), { label: `glow-blur-${index}` }));
    for (const blur of this.blurs) blur.set({ picked });
    this.composite = effect(gpu, prepareShader(COMPOSITE_WGSL), { label: "glow-composite" });
    this.composite.set({ picked });
  }

  // Off draws the picture straight to the output, so a zero glow costs nothing.
  draw(frame: Frame, output: Target, picture: Effect, strength: number): void {
    if (strength <= 0) {
      frame.pass(output, picture);
      return;
    }
    this.fit(output.size);
    const [nearA, nearB] = this.near;
    const [farA, farB] = this.far;
    frame.pass(this.scene, picture);
    this.bright.set({ src: this.scene });
    frame.pass(nearA, this.bright);
    const sources = [nearA, nearB, nearA, farA];
    const outputs = [nearB, nearA, farA, farB];
    this.blurs.forEach((blur, index) => {
      blur.set({ src: sources[index], blur: { texel: sources[index].texelSize, ...BLURS[index] } });
      frame.pass(outputs[index], blur);
    });
    this.composite.set({ scene: this.scene, near: nearA, far: farB, composite: { strength } });
    frame.pass(output, this.composite);
  }

  fit([width, height]: readonly [number, number]): void {
    if (this.scene.size[0] === width && this.scene.size[1] === height) return;
    const scaled = (divisor: number): [number, number] => [Math.max(1, Math.round(width / divisor)), Math.max(1, Math.round(height / divisor))];
    this.scene.resize([width, height]);
    for (const half of this.near) half.resize(scaled(NEAR_DIVISOR));
    for (const quarter of this.far) quarter.resize(scaled(FAR_DIVISOR));
  }
}
