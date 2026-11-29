export const STAGES = ["fold", "continuous", "spin", "mirrors", "kick"];

// A stage other than fold and kick only means something while the fold is on.
export const stageAvailable = (stage, toggles) => stage === "fold" || stage === "kick" || toggles.fold;

export function knobAvailable(knob, toggles) {
  if (knob === "window" || knob === "lanes") return toggles.fold;
  if (knob === "mirror") return toggles.fold && toggles.mirrors;
  if (knob === "kick") return toggles.fold && toggles.kick;
  return true;
}
