// A small immediate-mode widget set over Canvas2D: every frame redraws the
// widgets and reads the pointer state collected from SDL events.
import { clamp } from "../src/signal.ts";
import type { SKRSContext2D } from "@napi-rs/canvas";

export type Rect = { x: number; y: number; w: number; h: number };

export const COLOURS = {
  panel: "#14141f",
  ink: "#f8f8f2",
  muted: "#8a8a9e",
  warn: "#ffc040",
  error: "#ff5555",
  border: "#44475a",
  track: "#282a36",
  fill: "#bd93f9",
  handle: "#ffffff",
};
const FONT = "13px sans-serif";
const TEXT_INSET = 4;
const BORDER_WIDTH = 1;
const BOX_SIZE = 12;
const HANDLE_WIDTH = 6;

export const inside = (rect: Rect, point: { x: number; y: number }) =>
  point.x >= rect.x && point.x < rect.x + rect.w && point.y >= rect.y && point.y < rect.y + rect.h;

export class Ui {
  // Set by begin(); drawing before the first begin() call is a bug.
  declare context: SKRSContext2D;
  pointer = { x: -1, y: -1, down: false, pressed: false };
  click = false;
  dragging: string | null = null;
  // The open dropdown or menu, drawn last and given the pointer first.
  overlay: { id: string; rect: Rect } | null = null;
  layer: "base" | "overlay" = "base";

  move(x: number, y: number) {
    Object.assign(this.pointer, { x, y });
  }

  press(x: number, y: number) {
    Object.assign(this.pointer, { x, y, down: true, pressed: true });
  }

  release() {
    this.pointer.down = false;
    this.dragging = null;
  }

  begin(context: SKRSContext2D) {
    this.context = context;
    context.font = FONT;
    context.textBaseline = "middle";
    this.layer = "base";
    this.click = this.pointer.pressed;
    this.pointer.pressed = false;
    // A press outside the open overlay closes it and reaches nothing else.
    if (this.click && this.overlay && !inside(this.overlay.rect, this.pointer)) {
      this.overlay = null;
      this.click = false;
    }
  }

  open(id: string, rect: Rect) {
    this.overlay = this.overlay?.id === id ? null : { id, rect };
  }

  isOpen(id: string) {
    return this.overlay?.id === id;
  }

  hovered(rect: Rect) {
    const covered = this.layer === "base" && this.overlay && inside(this.overlay.rect, this.pointer);
    return !covered && inside(rect, this.pointer);
  }

  clicked(rect: Rect) {
    const reaches = this.layer === "overlay" || !this.overlay || !inside(this.overlay.rect, this.pointer);
    if (!this.click || !reaches || !inside(rect, this.pointer)) return false;
    this.click = false;
    return true;
  }

  box(rect: Rect, fill: string, border = COLOURS.border) {
    const context = this.context;
    context.fillStyle = fill;
    context.fillRect(rect.x, rect.y, rect.w, rect.h);
    context.strokeStyle = border;
    context.lineWidth = BORDER_WIDTH;
    context.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1);
  }

  text(text: string, x: number, y: number, colour = COLOURS.ink, align: SKRSContext2D["textAlign"] = "left") {
    this.context.fillStyle = colour;
    this.context.textAlign = align;
    this.context.fillText(text, x, y);
  }

  button(rect: Rect, label: string, colour = COLOURS.ink) {
    this.box(rect, this.hovered(rect) ? COLOURS.border : COLOURS.track);
    this.text(label, rect.x + TEXT_INSET, rect.y + rect.h / 2, colour);
    return this.clicked(rect);
  }

  // Returns true when the box was flipped. A greyed box cannot be flipped.
  checkbox(rect: Rect, on: boolean, label: string | null, enabled = true) {
    const middle = rect.y + rect.h / 2;
    const square = { x: rect.x, y: middle - BOX_SIZE / 2, w: BOX_SIZE, h: BOX_SIZE };
    const colour = enabled ? COLOURS.ink : COLOURS.muted;
    this.box(square, on ? (enabled ? COLOURS.fill : COLOURS.muted) : COLOURS.track);
    if (label) this.text(label, rect.x + BOX_SIZE + TEXT_INSET * 2, middle, colour);
    return enabled && this.clicked(rect);
  }

  // Returns the new 0..1 position while dragged, else null.
  slider(id: string, rect: Rect, fraction: number, enabled = true) {
    this.box(rect, COLOURS.track);
    const fillColour = enabled ? COLOURS.fill : COLOURS.muted;
    if (enabled && this.clicked(rect)) this.dragging = id;
    const moved = this.dragging === id ? clamp((this.pointer.x - rect.x) / rect.w, 0, 1) : null;
    const at = moved ?? fraction;
    this.context.fillStyle = fillColour;
    this.context.fillRect(rect.x, rect.y, rect.w * at, rect.h);
    if (enabled) {
      this.context.fillStyle = COLOURS.handle;
      this.context.fillRect(rect.x + (rect.w - HANDLE_WIDTH) * at, rect.y, HANDLE_WIDTH, rect.h);
    }
    return moved;
  }
}
