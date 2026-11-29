import type { Parameter, Stage, Toggles } from "./fold.ts";

export const STAGES: readonly Stage[] = ["fold", "continuous", "spin", "mirrors", "kick"];

// A stage other than fold and kick only means something while the fold is on.
export const stageAvailable = (stage: Stage, toggles: Toggles): boolean =>
  stage === "fold" || stage === "kick" || toggles.fold;

export function knobAvailable(knob: Parameter | "wander", toggles: Toggles): boolean {
  if (knob === "window" || knob === "lanes") return toggles.fold;
  if (knob === "mirror") return toggles.fold && toggles.mirrors;
  if (knob === "kick") return toggles.fold && toggles.kick;
  return true;
}
