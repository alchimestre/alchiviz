// The fold as a WGSL fragment effect.
export const FOLD_WGSL = /* wgsl */ `
const tau = 6.28318530718;
const luma = vec3f(0.2126, 0.7152, 0.0722);
// Foil only on the drawn terrain: below the low edge the background stays matte.
const foil_low = 0.06;
const foil_high = 0.45;
const foil_tint = 0.55;
const sweep_axis = vec2f(0.72, 0.52);
const sweep_span = 2.4;
const band_width = 0.36;
const glint_width = 0.085;
const band_gain = 0.14;
const glint_gain = 0.1;
// Rainbow stripes, as on a diffraction foil: each stripe walks the visible spectrum once,
// violet to red in micrometres, and stripes repeat per unit of screen.
const violet = 0.40;
const spectrum_span = 0.32;
const rainbow_spread = 2.0;
// Brightness bends the stripes, so they follow the terrain like the card's etched contours.
const rainbow_relief = 0.8;
const rainbow_ring_spread = 1.2;
const rainbow_width = 0.7;
const rainbow_mix = 0.8;
const rainbow_lift = 0.3;
const rainbow_gain = 1.6;
const sparkle_gain = 0.35;
const sparkle_sharpness = 24.0;
const kick_flash = 1.5;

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
  shimmer: f32,
  sweep_phase: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var picture: texture_2d<f32>;
@group(0) @binding(2) var picked: sampler;

fn bounced(v: f32, extent: f32) -> f32 {
  if (extent <= 0.0) { return v; }
  let period = 2.0 * extent;
  var folded = v % period;
  if (folded < 0.0) { folded += period; }
  if (folded > extent) { folded = extent * 2.0 - folded; }
  return folded;
}

// Every law maps a pixel offset from the centre to (depth coordinate, angle, winding); bend does the rest.
// Winding is the depth a law adds by angle alone; bend leaves it out of spin and ring shift, or the atan2 seam shows.
fn law_map(q: vec2f, half_min: f32) -> vec3f {
  switch i32(round(u.fold_kind)) {
    case 2: { return vec3f(length(q) / half_min, atan2(q.y, q.x), 0.0); }
    case 3: { return spiral_map(q, half_min); }
    case 4: { return vec3f(polygon_map(q, half_min), 0.0); }
    case 5: { return vec3f(corridor_map(q, half_min), 0.0); }
    case 6: { return vec3f(twin_map(q, half_min), 0.0); }
    case 7: { return vec3f(ripple_map(q, half_min), 0.0); }
    default: { return vec3f(tunnel_map(q, half_min), 0.0); }
  }
}

fn tunnel_map(q: vec2f, half_min: f32) -> vec2f {
  return vec2f(log(length(q) / half_min + 0.01), atan2(q.y, q.x));
}

// Whole rings per turn, so the depth steps by whole rings at the atan2 seam.
const spiral_arms: f32 = 2.0;

fn spiral_map(q: vec2f, half_min: f32) -> vec3f {
  let angle = atan2(q.y, q.x);
  let winding = spiral_arms * angle / tau;
  let radial = log(length(q) / half_min + 0.01);
  return vec3f(radial + winding / u.ring_count, angle, winding);
}

const polygon_sides: f32 = 6.0;
const polygon_depth_floor: f32 = 0.01;
fn polygon_map(q: vec2f, half_min: f32) -> vec2f {
  let sector = tau / polygon_sides;
  let angle = atan2(q.y, q.x);
  let in_sector = angle - sector * floor(angle / sector);
  let edge_distance = length(q) * cos(in_sector - sector * 0.5);
  return vec2f(log(edge_distance / half_min + polygon_depth_floor), angle);
}

const corridor_horizon_eps: f32 = 0.01;
const corridor_horizon_px: f32 = 1.0;
fn corridor_map(q: vec2f, half_min: f32) -> vec2f {
  let height = abs(q.y);
  let depth = log(height / half_min + corridor_horizon_eps);
  let lateral = atan2(q.x, height + corridor_horizon_px);
  return vec2f(depth, lateral);
}

const twin_focus_fraction: f32 = 0.5;
const twin_epsilon_px: f32 = 1.0;

fn twin_map(q: vec2f, half_min: f32) -> vec2f {
  let focus_offset = twin_focus_fraction * half_min;
  let focus_a = vec2f(-focus_offset, 0.0);
  let focus_b = vec2f(focus_offset, 0.0);
  let to_a = q - focus_a;
  let to_b = q - focus_b;
  let depth = log((length(to_a) + twin_epsilon_px) / (length(to_b) + twin_epsilon_px));
  let angle = atan2(to_a.x * to_b.y - to_a.y * to_b.x, dot(to_a, to_b));
  return vec2f(depth, angle);
}

const ripple_wavelength: f32 = 0.5;
const ripple_amplitude: f32 = 0.15;
const ripple_angle_scale: f32 = 1.5;
fn ripple_map(q: vec2f, half_min: f32) -> vec2f {
  let along = q.x / half_min;
  let wave = ripple_amplitude * sin(tau * along / ripple_wavelength);
  return vec2f(q.y / half_min + wave, along * ripple_angle_scale);
}

fn bend(p: vec2f) -> vec2f {
  let centre = u.size * 0.5;
  let q = p - centre;
  let half_min = min(u.canvas.x, u.canvas.y) * 0.5;
  let mapped = law_map(q, half_min);

  let depth = mapped.x * u.ring_count - u.rush_phase - u.heart * u.kick_push;
  let level = floor(depth);
  let within = clamp(depth - level, 0.0, 1.0);
  let eased = within * within * (3.0 - 2.0 * within);
  var parity = level % 2.0;
  if (parity < 0.0) { parity += 2.0; }
  let band = select(1.0 - eased, eased, parity < 1.0);

  let turned_angle = mapped.y + u.turn_phase * u.spin_rate + (depth - mapped.z) * u.ring_shift;
  var angle = turned_angle;
  if (u.mirrors > 1.0) {
    let sector = tau / u.mirrors;
    var within_sector = turned_angle % sector;
    if (within_sector < 0.0) { within_sector += sector; }
    angle = min(within_sector, sector - within_sector);
  }

  var lane_band = band;
  if (u.continuous < 0.5) {
    lane_band = band % 1.0;
    if (lane_band < 0.0) { lane_band += 1.0; }
  }
  let reach = half_min * lane_band;
  let lane = vec2f(abs(cos(angle)) * reach, abs(sin(angle)) * reach);

  let turned = (level - mapped.z) * u.spin;
  let source = centre + vec2f(lane.x * cos(turned) - lane.y * sin(turned), lane.x * sin(turned) + lane.y * cos(turned));
  return vec2f(bounced(source.x, u.size.x), bounced(source.y, u.size.y));
}

fn sample_at(p: vec2f) -> vec4f {
  return textureSampleLevel(picture, picked, bend(p) / u.size, 0.0);
}

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  var base = textureSampleLevel(picture, picked, uv, 0.0);
  let p = vec2f(uv.x, 1.0 - uv.y) * u.size;
  if (u.fold_kind > 0.5) { base = folded(p); }
  if (i32(round(u.fold_kind)) == corridor_kind && u.shimmer > 0.0) { base = vec4f(glass(p, base.rgb), 1.0); }
  if (u.shimmer <= 0.0) { return base; }
  return vec4f(sheen(base.rgb, uv), 1.0);
}

// Corridor floor and ceiling as glass panes: each pane bends the fold like a pillow lens,
// splits it slightly into colours, mirrors the opposite surface toward the horizon and lights up on its seams.
const corridor_kind = 5;
const glass_panes_per_ring = 0.5;
const glass_lateral_panes = 1.5;
const glass_refraction_px = 22.0;
const glass_dispersion = 0.4;
const glass_tint = vec3f(0.80, 0.94, 1.0);
const glass_reflection = 0.6;
const glass_fresnel_power = 4.0;
const glass_seam_width = 0.05;
const glass_seam_gain = 0.5;

fn glass(p: vec2f, through: vec3f) -> vec3f {
  let centre = u.size * 0.5;
  let q = p - centre;
  let half_min = min(u.canvas.x, u.canvas.y) * 0.5;
  let height = abs(q.y) + corridor_horizon_px;
  let nearness = min(height / half_min, 1.0);
  let along = (log(height / half_min) * u.ring_count - u.rush_phase) * glass_panes_per_ring;
  let pane = fract(vec2f(q.x / height * glass_lateral_panes, along));
  let bulge = (pane - 0.5) * 2.0;
  let offset = bulge * glass_refraction_px * nearness * u.shimmer;
  let red = sample_at(p + offset * (1.0 + glass_dispersion)).r;
  let blue = sample_at(p + offset * (1.0 - glass_dispersion)).b;
  let transmitted = vec3f(red, through.g, blue) * mix(vec3f(1.0), glass_tint, min(u.shimmer, 1.0));
  let mirrored = sample_at(vec2f(p.x, u.size.y - p.y) + offset).rgb;
  let fresnel = clamp(pow(1.0 - nearness, glass_fresnel_power) * glass_reflection * u.shimmer, 0.0, 1.0);
  let edge = min(min(pane.x, 1.0 - pane.x), min(pane.y, 1.0 - pane.y));
  let seam = (1.0 - smoothstep(0.0, glass_seam_width, edge)) * glass_seam_gain * nearness * u.shimmer;
  return mix(transmitted, mirrored, fresnel) + vec3f(seam);
}

// Approximate visible wavelengths (micrometres) as display RGB, as on the holographic card.
fn wavelength_colour(wavelength: f32) -> vec3f {
  let response = (vec3f(wavelength) - vec3f(0.610, 0.545, 0.460)) / vec3f(0.045, 0.038, 0.032);
  let visible = smoothstep(0.380, 0.410, wavelength) * (1.0 - smoothstep(0.700, 0.780, wavelength));
  return exp(-0.5 * response * response) * visible;
}

// One stripe of spectrum per unit of phase, wrapping back to violet.
fn stripes(phase: f32) -> vec3f {
  return wavelength_colour(violet + fract(phase) * spectrum_span);
}

// Broad pearlescence, as on a holographic foil card: a cosine palette walked by position and time.
fn pearl(phase: f32) -> vec3f {
  return vec3f(0.55, 0.52, 0.64) + vec3f(0.43, 0.40, 0.34) * cos(tau * (phase + vec3f(0.05, 0.38, 0.63)));
}

// Fixed per pixel, so the sparkle glints as the band passes rather than crawling like static.
fn grain(pixel: vec2f) -> f32 {
  let p = vec2u(abs(pixel));
  var n = (p.x * 1597334677u) ^ (p.y * 3812015801u);
  n = (n ^ (n >> 16u)) * 2246822519u;
  return f32(n & 1023u) / 1023.0 - 0.5;
}

fn sheen(colour: vec3f, uv: vec2f) -> vec3f {
  let foil = smoothstep(foil_low, foil_high, dot(colour, luma)) * u.shimmer;
  let centred = uv - 0.5;
  let travel = fract(u.sweep_phase) * sweep_span - sweep_span * 0.5;
  let along = dot(centred, sweep_axis) + sin(uv.y * 4.0 + uv.x * 3.0) * 0.08 - travel;
  let band = exp(-pow(along / band_width, 2.0));
  let glint = exp(-pow(along / glint_width, 2.0));
  let tint = pearl(dot(centred, vec2f(0.48, -0.32)) + length(centred) * 0.6 + u.sweep_phase);
  let flash = 1.0 + u.heart * kick_flash;
  let sparkle = pow(max(grain(uv * u.size) + 0.5, 0.0), sparkle_sharpness) * glint;
  var lit = mix(colour, colour * tint * 1.4, foil * foil_tint);
  let level = dot(colour, luma);
  let phase = abs(along) * rainbow_spread + length(centred) * rainbow_ring_spread + level * rainbow_relief - u.sweep_phase;
  let film = stripes(phase) * (rainbow_lift + level) * rainbow_gain;
  let rainbow = exp(-pow(along / rainbow_width, 2.0));
  lit = mix(lit, film, clamp(foil * rainbow * rainbow_mix, 0.0, 1.0));
  lit += foil * flash * (tint * band * band_gain + (tint * 0.5 + 0.5) * glint * glint_gain + tint * sparkle * sparkle_gain);
  return lit;
}

// p is bottom-up: the fold is not symmetric in y.
fn folded(p: vec2f) -> vec4f {
  // Nine taps across the pixel average a lane seam inside it, as the CPU grid does.
  var blended = vec4f(0.0);
  for (var row = 0; row < 3; row++) {
    for (var column = 0; column < 3; column++) {
      let offset = vec2f(f32(column) - 1.0, f32(row) - 1.0) * (1.0 / 3.0);
      blended += sample_at(p + offset);
    }
  }
  return blended * (1.0 / 9.0);
}
`;
