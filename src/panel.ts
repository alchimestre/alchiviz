// The control panel: input, wander, stages and the midi bindings, as Tweakpane folders.
import { type BladeApi, type FolderApi, type ListBladeApi, Pane } from "tweakpane";
import * as Essentials from "@tweakpane/plugin-essentials";
import type { ButtonGridApi } from "@tweakpane/plugin-essentials";
import { type FoldName, type Parameter, type Sliders, FOLDS, PARAMETERS, tracks } from "./fold.ts";
import { type MidiSession, type Sink, TARGET_COLUMNS, isContinuous, signatureLabel, targetName } from "./midi.ts";
import { type Levels, SAMPLE_RATE } from "./signal.ts";
import { type Capture, SYSTEM_AUDIO } from "./capture.ts";
import { STAGES, knobAvailable, stageAvailable } from "./stages.ts";

export type PanelState = Sink & { animated: Sliders; levels: Levels };
export type App = { state: PanelState; midi: MidiSession; capture: Capture; selectDevice(deviceId: string): void };

const HZ_PER_KHZ = 1000;
const LEVEL_DECIMALS = 2;
const LIVE_DECIMALS = 2;
const MIDI_CELLS: [number, number] = [3, 1];
const LEARN_CELL = 0;
const MODE_CELL = 1;
const CLEAR_CELL = 2;
const DEFAULT_DEVICE = { text: "default", value: "" };
const SYSTEM_DEVICE = { text: "system audio (screen share)", value: SYSTEM_AUDIO };
const LAWS = Object.keys(FOLDS) as FoldName[];

export class Panel {
  pane = new Pane({ title: "alchiviz" });
  updates: (() => void)[] = [];

  constructor(app: App) {
    this.pane.registerPlugin(Essentials);
    this.input(app);
    this.stages(app.state);
    this.knobs(app.state);
    this.midi(app.midi);
  }

  // Disabled rows and button titles follow state that other rows and MIDI change.
  update(): void {
    for (const update of this.updates) update();
  }

  // Re-reads every bound value; needed after MIDI moved one.
  refresh(): void {
    this.pane.refresh();
  }

  toggle(): void {
    this.pane.hidden = !this.pane.hidden;
  }

  input({ state, capture, selectDevice }: App): void {
    const folder = this.pane.addFolder({ title: "input" });
    const device = folder.addBlade({ view: "list", label: "device", options: [DEFAULT_DEVICE, SYSTEM_DEVICE], value: DEFAULT_DEVICE.value }) as ListBladeApi<string>;
    // Rebuilding the list re-sets the value; reopening on that would prompt the share picker again.
    device.on("change", (event) => {
      if (event.value !== capture.selected || !capture.context) selectDevice(event.value);
    });
    folder.addButton({ title: "listen" }).on("click", () => selectDevice(device.value));
    const readout = {
      get status() {
        if (capture.error) return capture.error;
        if (!capture.context) return "press listen";
        if (capture.stalled(performance.now())) return "no samples arriving";
        return `${(SAMPLE_RATE / HZ_PER_KHZ).toFixed(1)} kHz · 1 ch`;
      },
      get level() {
        return state.levels.level;
      },
    };
    folder.addBinding(readout, "status", { readonly: true });
    folder.addBinding(readout, "level", { readonly: true, format: (value) => value.toFixed(LEVEL_DECIMALS) });
    let listed = "";
    this.updates.push(() => {
      const ids = capture.devices.map((entry) => entry.deviceId).join();
      if (ids === listed) return;
      listed = ids;
      const options = capture.devices.map((entry) => ({ text: entry.label || entry.deviceId, value: entry.deviceId }));
      device.options = [DEFAULT_DEVICE, SYSTEM_DEVICE, ...options];
      device.value = capture.selected;
    });
  }

  knobs(state: PanelState): void {
    const folder = this.pane.addFolder({ title: "knobs" });
    const wander = this.pane.addFolder({ title: "wander" });
    wander.addBinding(state, "intensity", { min: 0, max: 1 });
    for (const knob of PARAMETERS) {
      const { min, max, whole }: { min: number; max: number; whole?: boolean } = tracks[knob];
      const format = (value: number) => value.toFixed(whole ? 0 : LIVE_DECIMALS);
      const slider = folder.addBinding(state.sliders, knob, { min, max, step: whole ? 1 : undefined, format });
      const tick = wander.addBinding(wanderSwitch(state.wandering, knob), "on", { label: knob });
      const readout = liveReadout(tick);
      this.updates.push(() => {
        readout.value = format(state.animated[knob]);
        const unavailable = !knobAvailable(knob, state.toggles);
        setDisabled(slider, unavailable);
        setDisabled(tick, unavailable);
      });
    }
  }

  stages(state: PanelState): void {
    const folder = this.pane.addFolder({ title: "stages" });
    const law = folder.addBinding(state, "fold", { label: "fold", options: Object.fromEntries(LAWS.map((name) => [name, name])) });
    this.updates.push(() => setDisabled(law, !state.toggles.fold));
    for (const stage of STAGES) {
      const toggle = folder.addBinding(state.toggles, stage);
      this.updates.push(() => setDisabled(toggle, !stageAvailable(stage, state.toggles)));
    }
  }

  // Each row: arm learn, flip latch/toggle, clear. The next control that moves takes an armed row.
  midi(midi: MidiSession): void {
    const folder = this.pane.addFolder({ title: "midi", expanded: false });
    const status = {
      get controller() {
        return midi.controller ? midi.controller.deviceName() : "midi unavailable";
      },
      get lights() {
        return midi.controller?.destination ?? "none";
      },
      get hint() {
        if (midi.status) return midi.status;
        return midi.learn ? `move a control for ${targetName(midi.learn)}` : "press a row's first button, then move a knob or pad";
      },
      get last() {
        const last = midi.last;
        return last ? `${last.kind} ${last.control} = ${last.value}` : "none";
      },
    };
    for (const line of ["controller", "lights", "hint", "last"] as const) folder.addBinding(status, line, { readonly: true });
    for (const [title, targets] of TARGET_COLUMNS) {
      const column = folder.addFolder({ title, expanded: false });
      for (const target of targets) this.midiRow(column, midi, target);
    }
  }

  midiRow(column: FolderApi, midi: MidiSession, target: string): void {
    const row = column.addBlade({
      view: "buttongrid",
      size: MIDI_CELLS,
      cells: (x: number) => ({ title: x === CLEAR_CELL ? "clear" : "" }),
      label: targetName(target),
    }) as ButtonGridApi;
    row.on("click", ({ index: [cell] }) => {
      const binding = midi.bindings.forTarget(target);
      if (cell === LEARN_CELL) midi.learn = midi.learn === target ? null : target;
      if (cell === MODE_CELL && binding && !isContinuous(target)) midi.toggleMode(binding);
      if (cell === CLEAR_CELL) midi.clear(target);
    });
    const [learn, mode] = [row.cell(LEARN_CELL, 0), row.cell(MODE_CELL, 0)];
    this.updates.push(() => {
      const binding = midi.bindings.forTarget(target);
      const signature = binding ? signatureLabel(binding.signature) : "unbound";
      setTitle(learn, midi.learn === target ? "..." : signature);
      // A pad set to Toggle sends 127 and 0 on presses, so its release must count as a press.
      setTitle(mode, binding && !isContinuous(target) ? binding.mode : "-");
    });
  }
}

// Tweakpane has no checkbox-plus-monitor row, so the value goes into the checkbox's value column.
function liveReadout(tick: BladeApi): HTMLOutputElement {
  const column = tick.element.querySelector(".tp-lblv_v");
  if (!column) throw new Error("tweakpane changed its checkbox row");
  const readout = document.createElement("output");
  column.classList.add("wander-value");
  column.append(readout);
  return readout;
}

// A checkbox needs a boolean property; the wandering knobs live in a set MIDI also writes.
function wanderSwitch(wandering: Set<string>, knob: Parameter) {
  return {
    get on() {
      return wandering.has(knob);
    },
    set on(enabled: boolean) {
      if (enabled) wandering.add(knob);
      else wandering.delete(knob);
    },
  };
}

function setDisabled(api: BladeApi, disabled: boolean): void {
  if (api.disabled !== disabled) api.disabled = disabled;
}

function setTitle(cell: { title: string } | undefined, title: string): void {
  if (cell && cell.title !== title) cell.title = title;
}
