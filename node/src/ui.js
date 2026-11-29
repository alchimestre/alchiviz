// A small immediate-mode widget set over Canvas2D: every frame redraws the
// widgets and reads the pointer state collected from SDL events.
import { clamp } from "./signal.js";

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
const LINE_HEIGHT = 17;

export const inside = (rect, point) =>
  point.x >= rect.x && point.x < rect.x + rect.w && point.y >= rect.y && point.y < rect.y + rect.h;

export class Ui {
  pointer = { x: -1, y: -1, down: false, pressed: false };
  dragging = null;
  // The open dropdown or menu, drawn last and given the pointer first.
  overlay = null;
  layer = "base";

  move(x, y) {
    Object.assign(this.pointer, { x, y });
  }

  press(x, y) {
    Object.assign(this.pointer, { x, y, down: true, pressed: true });
  }

  release() {
    this.pointer.down = false;
    this.dragging = null;
  }

  begin(context) {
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

  open(id, rect) {
    this.overlay = this.overlay?.id === id ? null : { id, rect };
  }

  isOpen(id) {
    return this.overlay?.id === id;
  }

  hovered(rect) {
    const covered = this.layer === "base" && this.overlay && inside(this.overlay.rect, this.pointer);
    return !covered && inside(rect, this.pointer);
  }

  clicked(rect) {
    const reaches = this.layer === "overlay" || !this.overlay || !inside(this.overlay.rect, this.pointer);
    if (!this.click || !reaches || !inside(rect, this.pointer)) return false;
    this.click = false;
    return true;
  }

  box(rect, fill, border = COLOURS.border) {
    const context = this.context;
    context.fillStyle = fill;
    context.fillRect(rect.x, rect.y, rect.w, rect.h);
    context.strokeStyle = border;
    context.lineWidth = BORDER_WIDTH;
    context.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1);
  }

  text(text, x, y, colour = COLOURS.ink, align = "left") {
    this.context.fillStyle = colour;
    this.context.textAlign = align;
    this.context.fillText(text, x, y);
  }

  button(rect, label, colour = COLOURS.ink) {
    this.box(rect, this.hovered(rect) ? COLOURS.border : COLOURS.track);
    this.text(label, rect.x + TEXT_INSET, rect.y + rect.h / 2, colour);
    return this.clicked(rect);
  }

  // Returns true when the box was flipped. A greyed box cannot be flipped.
  checkbox(rect, on, label, enabled = true) {
    const middle = rect.y + rect.h / 2;
    const square = { x: rect.x, y: middle - BOX_SIZE / 2, w: BOX_SIZE, h: BOX_SIZE };
    const colour = enabled ? COLOURS.ink : COLOURS.muted;
    this.box(square, on ? (enabled ? COLOURS.fill : COLOURS.muted) : COLOURS.track);
    if (label) this.text(label, rect.x + BOX_SIZE + TEXT_INSET * 2, middle, colour);
    return enabled && this.clicked(rect);
  }

  // Returns the new 0..1 position while dragged, else null.
  slider(id, rect, fraction, enabled = true) {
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

  // Word-wrapped text from (x, y) within `width`; returns the height used.
  paragraph(text, x, y, width, colour = COLOURS.ink) {
    let line = "";
    let row = 0;
    for (const word of text.split(" ")) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && this.context.measureText(candidate).width > width) {
        this.text(line, x, y + row++ * LINE_HEIGHT + LINE_HEIGHT / 2, colour);
        line = word;
      } else line = candidate;
    }
    this.text(line, x, y + row * LINE_HEIGHT + LINE_HEIGHT / 2, colour);
    return (row + 1) * LINE_HEIGHT;
  }
}
