export const CENTRES = [
  [-0.743643887037151, 0.13182590420533],
  [-1.25066, 0.02012],
  [-1.769378833, 0.003138996],
];
export const ITERATIONS = 192;
export const ESCAPE_SQUARED = 256;
export const START_EXTENT = 0.08;
const END_EXTENT = 0.0005;
export const ZOOM_LOG_SCALE = Math.log(START_EXTENT / END_EXTENT);
export const CYCLE_SECONDS = 60;
export const TRANSITION_START = 0.9;

const POINT_FLOATS = 2;

// Each region's orbit of z = z*z + c from z = 0, in f64, stored as f32 pairs.
export function referenceOrbits() {
  const stride = (ITERATIONS + 1) * POINT_FLOATS;
  const orbits = new Float32Array(CENTRES.length * stride);
  CENTRES.forEach(([centreReal, centreImaginary], region) => {
    let real = 0;
    let imaginary = 0;
    for (let iteration = 1; iteration <= ITERATIONS; iteration++) {
      [real, imaginary] = [real * real - imaginary * imaginary + centreReal, 2 * real * imaginary + centreImaginary];
      orbits.set([real, imaginary], region * stride + iteration * POINT_FLOATS);
    }
  });
  return orbits;
}