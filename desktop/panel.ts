// The panels drawn over the frame: the input pane on the left, the stage
// toggles on the right, and the midi menu.
import { STAGES, knobAvailable, stageAvailable } from "../src/stages.ts";
import { type FoldName, type Parameter, type Sliders, FOLDS, PARAMETERS, fraction, trackValue, tracks } from "../src/fold.ts";
import { type MidiSession, type Sink, TARGET_COLUMNS, isContinuous, signatureLabel, targetName } from "../src/midi.ts";
import { type Levels, clamp } from "../src/signal.ts";
import { COLOURS, type Rect, type Ui } from "./ui.ts";
import { spectrum } from "../src/wave.ts";

export type Device = {
  readonly names: string[];
  readonly selected: number;
  rate: number;
  select(index: number): void;
  stalled(): boolean;
};
export type PanelState = Sink & { wandering: Set<string>; animated: Sliders; levels: Levels };
export type App = { state: PanelState; midi: MidiSession; device: Device };

type Track = { min: number; max: number; whole?: boolean };
type TargetColumn = (typeof TARGET_COLUMNS)[number];
type StatusLine = [text: string, colour: string];

const MARGIN = 12;
const PAD_X = 10;
const PAD_Y = 8;
const GAP = 6;
const ROW = 22;
const TITLE = 20;
const ITEM = 20;
const LINE = 18;
const LABEL_W = 64;
const SLIDER_W = 160;
const SLIDER_H = 14;
const TICK_W = 24;
const VALUE_W = 38;
const DROPDOWN_W = 300;
const STAGE_W = 130;
const LAW_W = 100;
const MENU_BUTTON = { w: 44, h: 20 };
const COLOUR_CELLS = 32;
const HANDLE_W = 3;
const NAME_W = 76;
const SIGNATURE_W = 74;
const MODE_W = 46;
const COLUMN_W = 226;
const CLEAR_W = 16;
const MENU_LINES = 5;
const HZ_PER_KHZ = 1000;
const KNOBS = PARAMETERS;
const INPUT_W = PAD_X * 2 + LABEL_W + SLIDER_W + TICK_W + VALUE_W + GAP * 3;
const PANES_Y = MARGIN + MENU_BUTTON.h + GAP;
const LAWS = Object.keys(FOLDS) as FoldName[];

export function drawPanel(ui: Ui, app: App, width: number): void {
  const menuButton = { x: MARGIN, y: MARGIN, ...MENU_BUTTON };
  if (ui.button(menuButton, "midi")) ui.open("midi", midiMenuRect(width));
  inputPane(ui, app, MARGIN, PANES_Y);
  stagePane(ui, app, width - MARGIN, PANES_Y);
  ui.layer = "overlay";
  const overlay = ui.overlay;
  if (overlay?.id === "device") deviceList(ui, app, overlay.rect);
  if (overlay?.id === "law") lawList(ui, app, overlay.rect);
  if (overlay?.id === "midi") {
    overlay.rect = midiMenuRect(width);
    midiMenu(ui, app.midi, overlay.rect, width);
  }
}

function inputPane(ui: Ui, app: App, x: number, y: number): void {
  const { state, device } = app;
  const stalled = device.stalled();
  const height = PAD_Y * 2 + TITLE + ROW * (2 + (stalled ? 1 : 0) + KNOBS.length + 1);
  ui.box({ x, y, w: INPUT_W, h: height }, COLOURS.panel);
  const left = x + PAD_X;
  let top = y + PAD_Y;
  ui.text("input", left, top + TITLE / 2, COLOURS.muted);
  top += TITLE;
  const picker = { x: left, y: top + 1, w: DROPDOWN_W, h: ITEM };
  if (ui.button(picker, device.names[device.selected])) ui.open("device", listRect(picker, device.names.length));
  top += ROW;
  ui.text(`${(device.rate / HZ_PER_KHZ).toFixed(1)} kHz  ·  1 ch  ·  level ${state.levels.level.toFixed(2)}`, left, top + ROW / 2);
  top += ROW;
  if (stalled) {
    ui.text("no samples arriving", left, top + ROW / 2, COLOURS.warn);
    top += ROW;
  }
  const intensity = sliderRow(ui, state, "wander", left, top, state.intensity);
  if (intensity !== null) state.intensity = intensity;
  for (const knob of KNOBS) parameterRow(ui, state, knob, left, (top += ROW));
}

function parameterRow(ui: Ui, state: PanelState, knob: Parameter, x: number, y: number): void {
  const track = tracks[knob];
  const moved = sliderRow(ui, state, knob, x, y, fraction(track, state.sliders[knob]));
  if (moved !== null) state.sliders[knob] = trackValue(track, moved);
}

// A label, a slider and, for every knob but the master, its wander tick and live value.
function sliderRow(ui: Ui, state: PanelState, knob: Parameter | "wander", x: number, y: number, position: number): number | null {
  const available = knobAvailable(knob, state.toggles);
  ui.text(knob, x, y + ROW / 2, available ? COLOURS.ink : COLOURS.muted);
  const track = { x: x + LABEL_W + GAP, y: y + (ROW - SLIDER_H) / 2, w: SLIDER_W, h: SLIDER_H };
  const moved = knob === "colour" ? colourBar(ui, track, position) : ui.slider(knob, track, position, available);
  if (knob !== "wander") wanderTick(ui, state, knob, track.x + SLIDER_W + GAP, y, available);
  return moved;
}

// The colour row's track shows the whole hue wheel, so it reads as colour before it is touched.
function colourBar(ui: Ui, rect: Rect, position: number): number | null {
  if (ui.clicked(rect)) ui.dragging = "colour";
  const moved = ui.dragging === "colour" ? clamp((ui.pointer.x - rect.x) / rect.w, 0, 1) : null;
  const cellWidth = rect.w / COLOUR_CELLS;
  for (let cell = 0; cell < COLOUR_CELLS; cell++) {
    const [red, green, blue] = spectrum((cell + 0.5) / COLOUR_CELLS);
    ui.context.fillStyle = `rgb(${red},${green},${blue})`;
    ui.context.fillRect(rect.x + cellWidth * cell, rect.y, Math.ceil(cellWidth), rect.h);
  }
  ui.context.fillStyle = COLOURS.handle;
  ui.context.fillRect(rect.x + (moved ?? position) * (rect.w - HANDLE_W), rect.y, HANDLE_W, rect.h);
  return moved;
}

function wanderTick(ui: Ui, state: PanelState, knob: Parameter, x: number, y: number, available: boolean): void {
  const tick = { x, y, w: TICK_W, h: ROW };
  const on = state.wandering.has(knob);
  if (ui.checkbox(tick, on, null, available)) on ? state.wandering.delete(knob) : state.wandering.add(knob);
  const value = state.animated[knob];
  const track: Track = tracks[knob];
  const shown = track.whole ? value.toFixed(0) : value.toFixed(2);
  ui.text(shown, x + TICK_W + VALUE_W, y + ROW / 2, available ? COLOURS.ink : COLOURS.muted, "right");
}

function stagePane(ui: Ui, app: App, right: number, y: number): void {
  const { state } = app;
  const width = PAD_X * 2 + STAGE_W + LAW_W;
  const x = right - width;
  ui.box({ x, y, w: width, h: PAD_Y * 2 + TITLE + STAGES.length * ROW }, COLOURS.panel);
  const left = x + PAD_X;
  ui.text("stages", left, y + PAD_Y + TITLE / 2, COLOURS.muted);
  STAGES.forEach((stage, index) => {
    const top = y + PAD_Y + TITLE + index * ROW;
    const box = { x: left, y: top, w: STAGE_W, h: ROW };
    if (ui.checkbox(box, state.toggles[stage], stage, stageAvailable(stage, state.toggles))) state.toggles[stage] = !state.toggles[stage];
    if (stage === "fold") foldPicker(ui, state, left + STAGE_W, top);
  });
}

function foldPicker(ui: Ui, state: PanelState, x: number, y: number): void {
  if (!state.toggles.fold) {
    ui.text(state.fold, x, y + ROW / 2, COLOURS.muted);
    return;
  }
  const picker = { x, y: y + 1, w: LAW_W, h: ITEM };
  if (ui.button(picker, state.fold)) ui.open("law", listRect(picker, LAWS.length));
}

const listRect = (anchor: Rect, count: number): Rect => ({ x: anchor.x, y: anchor.y + anchor.h, w: anchor.w, h: count * ITEM });

function deviceList(ui: Ui, app: App, rect: Rect): void {
  const picked = pickFromList(ui, rect, app.device.names, app.device.selected);
  if (picked >= 0) app.device.select(picked);
}

function lawList(ui: Ui, app: App, rect: Rect): void {
  const { state } = app;
  const picked = pickFromList(ui, rect, LAWS, LAWS.indexOf(state.fold));
  if (picked >= 0) state.fold = LAWS[picked];
}

// Returns the clicked index, or -1; a pick closes the list.
function pickFromList(ui: Ui, rect: Rect, items: readonly string[], selected: number): number {
  ui.box(rect, COLOURS.panel);
  let picked = -1;
  items.forEach((item, index) => {
    const row = { x: rect.x, y: rect.y + index * ITEM, w: rect.w, h: ITEM };
    if (ui.button(row, item, index === selected ? COLOURS.fill : COLOURS.ink)) picked = index;
  });
  if (picked >= 0) ui.overlay = null;
  return picked;
}

// The target columns wrap into as many rows as the window width needs.
function midiLayout(width: number): { perRow: number; rows: TargetColumn[][] } {
  const room = width - MARGIN * 2 - PAD_X * 2;
  const perRow = clamp(Math.floor(room / COLUMN_W), 1, TARGET_COLUMNS.length);
  const rows: TargetColumn[][] = [];
  for (let at = 0; at < TARGET_COLUMNS.length; at += perRow) rows.push(TARGET_COLUMNS.slice(at, at + perRow));
  return { perRow, rows };
}

const blockHeight = (row: TargetColumn[]): number => LINE + Math.max(...row.map(([, targets]) => targets.length)) * ROW;

function midiMenuRect(width: number): Rect {
  const { perRow, rows } = midiLayout(width);
  const columns = rows.reduce((sum, row) => sum + blockHeight(row), 0);
  const height = PAD_Y * 2 + LINE * MENU_LINES + columns;
  return { x: MARGIN, y: MARGIN + MENU_BUTTON.h, w: PAD_X * 2 + COLUMN_W * perRow, h: height };
}

// Every mappable control and what drives it. Clicking a name arms it; the next control that moves takes it.
function midiMenu(ui: Ui, midi: MidiSession, rect: Rect, width: number): void {
  ui.box(rect, COLOURS.panel);
  const left = rect.x + PAD_X;
  let top = rect.y + PAD_Y;
  for (const [text, colour] of midiStatusLines(midi)) {
    ui.text(text, left, top + LINE / 2, colour);
    top += LINE;
  }
  top = rect.y + PAD_Y + LINE * MENU_LINES;
  for (const row of midiLayout(width).rows) {
    row.forEach(([title, targets], column) => {
      const x = left + column * COLUMN_W;
      ui.text(title, x, top + LINE / 2, COLOURS.muted);
      targets.forEach((target, index) => midiRow(ui, midi, target, x, top + LINE + index * ROW));
    });
    top += blockHeight(row);
  }
}

function midiStatusLines(midi: MidiSession): StatusLine[] {
  const controller = midi.controller;
  const last = midi.last;
  return [
    [`controller: ${controller ? controller.deviceName() : "midi unavailable"}`, COLOURS.ink],
    controller?.destination && [`lights: ${controller.destination}`, COLOURS.muted],
    midi.status && [midi.status, COLOURS.error],
    midi.learn
      ? [`move a control for ${targetName(midi.learn)}`, COLOURS.warn]
      : ["click a name, then move a knob or pad", COLOURS.muted],
    last && [`last ${last.kind} ${last.control} = ${last.value}`, COLOURS.muted],
  ].filter((line): line is StatusLine => Boolean(line));
}

function midiRow(ui: Ui, midi: MidiSession, target: string, x: number, y: number): void {
  const middle = y + ROW / 2;
  const name = { x, y: y + 1, w: NAME_W, h: ITEM };
  if (ui.button(name, midi.learn === target ? "..." : targetName(target))) midi.learn = target;
  let at = x + NAME_W + GAP;
  const binding = midi.bindings.forTarget(target);
  if (!binding) {
    ui.text("unbound", at, middle, COLOURS.muted);
    return;
  }
  ui.text(signatureLabel(binding.signature), at, middle);
  at += SIGNATURE_W;
  // A pad set to Toggle sends 127 and 0 on presses, so its release must count as a press.
  if (!isContinuous(target)) {
    if (ui.button({ x: at, y: y + 1, w: MODE_W, h: ITEM }, binding.mode, COLOURS.muted)) midi.toggleMode(binding);
    at += MODE_W + GAP;
  }
  if (ui.button({ x: at, y: y + 1, w: CLEAR_W, h: ITEM }, "x", COLOURS.muted)) midi.clear(target);
}
