// The words under the panels: what the thing under the mouse does.

export const STAGES = ["fold", "continuous", "spin", "mirrors", "kick"];

// A stage other than fold and kick only means something while the fold is on.
export const stageAvailable = (stage, toggles) => stage === "fold" || stage === "kick" || toggles.fold;

export function knobAvailable(knob, toggles) {
  if (knob === "window" || knob === "lanes") return toggles.fold;
  if (knob === "mirror") return toggles.fold && toggles.mirrors;
  if (knob === "kick") return toggles.fold && toggles.kick;
  return true;
}

export const KNOB_BLURBS = {
  speed:
    "How fast the effect clock steps. It scales the spin, the outward rush of the rings and the rate lanes start at, " +
    "so it sets the whole motion's tempo rather than one part of it. Captured loudness nudges it too, but only while the kick stage is on.",
  wander:
    "How far enabled sliders drift around their base positions. The wander tick to the right of each other slider selects it " +
    "independently, including colour. Left is off; right gives the widest movement. Values stay inside their tracks, and mirror " +
    "counts stay whole. Turning a tick off restores that slider's base value.",
  window:
    "The virtual window's scale, from one to six times the real window on a geometric track. Tunnel and rings use it to size " +
    "their lanes. Mandelbrot uses it to adjust the framing of its zoom route through different boundary regions.",
  lanes:
    "Texture repetition along the fold's depth. Tunnel uses log radius; rings uses linear radius; mandelbrot uses normalized " +
    "escape time. Mandelbrot lane changes are gradual and keep the boundary geometry unchanged.",
  colour:
    "Slides the whole heat ramp around the colour wheel, keeping every column's place in it. Left leaves the ramp as it is; " +
    "right takes it once round and back, so the cold end, the hot end and every band between them change hue together.",
  blur:
    "The soften pass over the 240 columns, run before the fold samples them. It smears each column into its neighbours, so " +
    "hard column edges become gradients. The fold magnifies the middle, so a little here goes a long way there.",
  mirror:
    "The kaleidoscope's facet count, in whole numbers from one to thirty-two. At the minimum it bypasses kaleidoscope " +
    "mirroring, like switching the mirrors stage off. Higher counts fold the spun and sheared angle into repeated reflected facets.",
  gate:
    "Where quiet columns start being pulled down. It is a gentle downward expander, not a switch: a column at the threshold " +
    "keeps half its level, one at twice the threshold keeps all of it, silence keeps none, and the ramp between is smooth, so " +
    "passages fade into the tunnel instead of blinking out. Applied after blur and level normalisation, so the output stays " +
    "thin. The track runs to 8.0; at maximum even the tallest columns keep only about 1.1% of their ungated height. Left is off.",
  kick:
    "Amount of bass-driven motion. Tunnel and rings combine a hit's throw, window swell, extra lanes and clock pace. " +
    "Mandelbrot uses a small, smoothed texture pulse without changing the camera, lane count or clock pace. " +
    "The left end removes audio modulation from the fold.",
};

export const STAGE_BLURBS = {
  fold:
    "Maps screen points back into the audio image. The dropdown selects tunnel, rings or mandelbrot. Tunnel uses log radius; " +
    "rings uses linear radius; mandelbrot uses escape time and orbit angle. The window slider sets the view scale, and its " +
    "wander tick varies that scale. Off draws the capture flat behind the panels.",
  continuous:
    "Disables separate lane rotation. Tunnel and rings also keep the outer edge connected instead of wrapping it to the " +
    "centre. Mandelbrot lane boundaries stay connected with either setting.",
  spin:
    "Turns the whole sampling frame with the effect clock at three times the clock's own rate, so the seams and every facet " +
    "edge sweep around the middle together. The speed slider scales the clock and so scales the spin. Off holds the frame's " +
    "angle still: the lanes still expand outward, but nothing rotates.",
  mirrors:
    "Folds the angle after clock spin and radial shear into kaleidoscope facets. The mirror slider sets a whole count from " +
    "one to thirty-two. One bypasses the kaleidoscope, as does switching this stage off. The radial fold still reflects alternate rings.",
  kick:
    "Applies bass-driven motion. Tunnel and rings change lane count, window scale and clock pace, with an extra push on each " +
    "hit. Mandelbrot uses a small, smoothed texture pulse without changing camera scale, lane count or pace. Off removes " +
    "audio modulation from the fold.",
};

export const LAW_BLURBS = {
  tunnel:
    "Log radius. Each ring covers the same fraction of an e-fold, so rings keep their thickness on screen and the picture " +
    "reads as a tunnel receding: the middle is far away and the rim is close. Alternate rings are reflected across their " +
    "seams, so the picture mirrors from the middle outwards.",
  rings:
    "Radius taken straight. Each ring is wider than the one inside it, so the frame repeats as copies that grow outward from " +
    "the middle instead of receding into it. Alternate rings are still reflected, which is what makes neighbouring copies mirror each other.",
  mandelbrot:
    "Visits three boundary regions for sixty effect-clock seconds each. The camera magnifies each view 160 times over the " +
    "first fifty-four seconds. The final six seconds hold both cameras and crossfade the pictures. Speed controls the pace; " +
    "window adjusts framing. Escape time and orbit angle select pixels from the audio image. The route repeats every three effect-clock minutes.",
};

const BLURBS = { knob: KNOB_BLURBS, stage: STAGE_BLURBS, law: LAW_BLURBS };

export const blurbText = ({ kind, name }) => BLURBS[kind][name];
