// The fold as a WGSL fragment effect: the same fold as the Metal shader in src/gpu.zig.
import {
  CENTRES, ESCAPE_SQUARED, ITERATIONS, START_EXTENT, TRANSITION_START, ZOOM_LOG_SCALE,
} from "./mandelbrot.ts";

const centres = CENTRES.map(([real, imaginary]) => `vec2f(${real}, ${imaginary})`).join(", ");
const float = (value: number) => (Number.isInteger(value) ? `${value}.0` : `${value}`);

export const FOLD_WGSL = /* wgsl */ `
const mandelbrot_iterations = ${ITERATIONS};
const mandelbrot_region_count = ${CENTRES.length};
const mandelbrot_escape_squared = ${float(ESCAPE_SQUARED)};
const mandelbrot_depth_scale = ${float(ITERATIONS)};
const mandelbrot_start_extent = ${float(START_EXTENT)};
const mandelbrot_zoom_log_scale = ${float(ZOOM_LOG_SCALE)};
const mandelbrot_transition_start = ${float(TRANSITION_START)};
const mandelbrot_reference_count = ${ITERATIONS + 1};
const mandelbrot_centres = array<vec2f, ${CENTRES.length}>(${centres});
const tau = 6.28318530718;

struct Uniforms {
  size: vec2f,
  canvas: vec2f,
  ring_count: f32,
  heart: f32,
  kick_push: f32,
  mirrors: f32,
  rush_phase: f32,
  turn_phase: f32,
  spin_rate: f32,
  spin: f32,
  ring_shift: f32,
  fold_kind: f32,
  continuous: f32,
  zoom_phase: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var picture: texture_2d<f32>;
@group(0) @binding(2) var picked: sampler;
@group(0) @binding(3) var<storage, read> orbits: array<vec2f>;
@group(0) @binding(4) var overlay: texture_2d<f32>;

fn bounced(v: f32, extent: f32) -> f32 {
  if (extent <= 0.0) { return v; }
  let period = 2.0 * extent;
  var folded = v % period;
  if (folded < 0.0) { folded += period; }
  if (folded > extent) { folded = extent * 2.0 - folded; }
  return folded;
}

fn complex_multiply(left: vec2f, right: vec2f) -> vec2f {
  return vec2f(left.x * right.x - left.y * right.y, left.x * right.y + left.y * right.x);
}

fn mandelbrot_fallback(q: vec2f, half_min: f32) -> vec2f {
  let depth = f32(mandelbrot_iterations) / mandelbrot_depth_scale + length(q) / half_min * 0.25;
  return vec2f(depth, atan2(q.y, q.x));
}

fn mandelbrot_branch(q: vec2f, half_min: f32, region: i32, progress: f32) -> vec2f {
  let dc = q / half_min * mandelbrot_start_extent * exp(-progress * mandelbrot_zoom_log_scale);
  let c = mandelbrot_centres[region] + dc;
  let cardioid_x = c.x - 0.25;
  let cardioid_q = cardioid_x * cardioid_x + c.y * c.y;
  if (cardioid_q * (cardioid_q + cardioid_x) <= 0.25 * c.y * c.y) { return mandelbrot_fallback(q, half_min); }
  let bulb_x = c.x + 1.0;
  if (bulb_x * bulb_x + c.y * c.y <= 0.0625) { return mandelbrot_fallback(q, half_min); }
  let reference_base = region * mandelbrot_reference_count;
  var delta = vec2f(0.0);
  for (var iteration = 0; iteration < mandelbrot_iterations; iteration++) {
    let reference_point = orbits[reference_base + iteration];
    delta = complex_multiply(2.0 * reference_point, delta) + complex_multiply(delta, delta) + dc;
    let z = orbits[reference_base + iteration + 1] + delta;
    let magnitude_squared = dot(z, z);
    if (magnitude_squared <= mandelbrot_escape_squared) { continue; }
    let escape = f32(iteration + 2) - log2(log(magnitude_squared) * 0.5);
    return vec2f(escape / mandelbrot_depth_scale, atan2(z.y, z.x));
  }
  return mandelbrot_fallback(q, half_min);
}

fn mandelbrot_travel_phase() -> f32 {
  var travel_phase = u.zoom_phase % f32(mandelbrot_region_count);
  if (travel_phase < 0.0) { travel_phase += f32(mandelbrot_region_count); }
  return travel_phase;
}

fn mandelbrot_coordinates(q: vec2f, half_min: f32, incoming: bool) -> vec2f {
  let travel_phase = mandelbrot_travel_phase();
  let shot = i32(floor(travel_phase));
  let region = shot % mandelbrot_region_count;
  let camera_progress = smoothstep(0.0, mandelbrot_transition_start, travel_phase - f32(shot));
  let next_region = (region + 1) % mandelbrot_region_count;
  return mandelbrot_branch(q, half_min, select(region, next_region, incoming), select(camera_progress, 0.0, incoming));
}

fn bend(p: vec2f, incoming: bool) -> vec2f {
  let centre = u.size * 0.5;
  let q = p - centre;
  let half_min = min(u.canvas.x, u.canvas.y) * 0.5;
  let radius = length(q);
  var mapped: vec2f;
  if (u.fold_kind > 2.5) {
    mapped = mandelbrot_coordinates(q, half_min, incoming);
  } else {
    let radial = select(log(radius / half_min + 0.01), radius / half_min, u.fold_kind > 1.5);
    mapped = vec2f(radial, atan2(q.y, q.x));
  }

  let depth = mapped.x * u.ring_count - u.rush_phase - u.heart * u.kick_push;
  let level = floor(depth);
  let within = clamp(depth - level, 0.0, 1.0);
  let eased = within * within * (3.0 - 2.0 * within);
  var parity = level % 2.0;
  if (parity < 0.0) { parity += 2.0; }
  let band = select(1.0 - eased, eased, parity < 1.0);

  let turned_angle = mapped.y + u.turn_phase * u.spin_rate + depth * u.ring_shift;
  var angle = turned_angle;
  if (u.mirrors > 1.0) {
    let sector = tau / u.mirrors;
    var within_sector = turned_angle % sector;
    if (within_sector < 0.0) { within_sector += sector; }
    angle = min(within_sector, sector - within_sector);
  }

  var lane_band = band;
  if (u.fold_kind <= 2.5 && u.continuous < 0.5) {
    lane_band = band % 1.0;
    if (lane_band < 0.0) { lane_band += 1.0; }
  }
  let reach = half_min * lane_band;
  let lane = vec2f(abs(cos(angle)) * reach, abs(sin(angle)) * reach);

  let turned = select(level, depth, u.fold_kind > 2.5) * u.spin;
  let source = centre + vec2f(lane.x * cos(turned) - lane.y * sin(turned), lane.x * sin(turned) + lane.y * cos(turned));
  return vec2f(bounced(source.x, u.size.x), bounced(source.y, u.size.y));
}

fn sample_at(p: vec2f, incoming: bool) -> vec4f {
  return textureSampleLevel(picture, picked, bend(p, incoming) / u.size, 0.0);
}

// The panel is drawn over the frame, unfolded, so it stays sharp.
@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let panel = textureSampleLevel(overlay, picked, uv, 0.0);
  var frame = textureSampleLevel(picture, picked, uv, 0.0);
  if (u.fold_kind > 0.5) { frame = folded(vec2f(uv.x, 1.0 - uv.y) * u.size); }
  return vec4f(mix(frame.rgb, panel.rgb, panel.a), 1.0);
}

// p is bottom-up, as the Metal shader's clip-space uv: the fold is not symmetric in y.
fn folded(p: vec2f) -> vec4f {
  if (u.fold_kind > 2.5) {
    let front = sample_at(p, false);
    let route_phase = mandelbrot_travel_phase();
    let weight = smoothstep(mandelbrot_transition_start, 1.0, route_phase - floor(route_phase));
    if (weight <= 0.0) { return front; }
    return mix(front, sample_at(p, true), weight);
  }

  // Nine taps across the pixel average a lane seam inside it, as the CPU grid does.
  var blended = vec4f(0.0);
  for (var row = 0; row < 3; row++) {
    for (var column = 0; column < 3; column++) {
      let offset = vec2f(f32(column) - 1.0, f32(row) - 1.0) * (1.0 / 3.0);
      blended += sample_at(p + offset, false);
    }
  }
  return blended * (1.0 / 9.0);
}
`;
