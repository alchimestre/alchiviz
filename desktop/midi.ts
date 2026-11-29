// Native MIDI through @julusian/midi, and the bindings kept in midi.conf.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type midiLibrary from "@julusian/midi";
import type { BindingStore, MidiPorts } from "../src/midi.ts";

type Library = typeof midiLibrary;

export function configFile(name: string, environment: NodeJS.ProcessEnv = process.env): string | null {
  if (environment.XDG_CONFIG_HOME) return join(environment.XDG_CONFIG_HOME, "alchiviz", name);
  return environment.HOME ? join(environment.HOME, ".config", "alchiviz", name) : null;
}

// One file holds the whole bindings text, whatever key the session asks for.
export function fileStore(path: string): BindingStore {
  return {
    getItem() {
      try {
        return readFileSync(path, "utf8");
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
        throw error;
      }
    },
    // Atomic, so a crash mid-write cannot truncate the bindings.
    setItem(_key, text) {
      mkdirSync(dirname(path), { recursive: true });
      const temporary = `${path}.tmp`;
      writeFileSync(temporary, text);
      renameSync(temporary, path);
    },
  };
}

// Sources are opened once at start; a controller plugged in later needs a restart.
export function nativePorts({ Input, Output }: Library): MidiPorts & { close(): void } {
  const inputs: InstanceType<Library["Input"]>[] = [];
  const sources = Input.getPortNames();
  const output = new Output();
  let opened: string | null = null;
  return {
    sources: () => sources,
    destinations: () => Output.getPortNames(),
    listen(receive) {
      sources.forEach((name, index) => {
        const input = new Input();
        input.on("message", (_delta, bytes) => receive(bytes, name));
        input.openPort(index);
        inputs.push(input);
      });
    },
    send(destination, bytes) {
      if (opened !== destination) {
        const index = Output.getPortNames().indexOf(destination);
        if (index < 0) return false;
        if (output.isPortOpen()) output.closePort();
        output.openPort(index);
        opened = destination;
      }
      output.sendMessage(bytes);
      return true;
    },
    close() {
      for (const input of inputs) input.closePort();
      if (output.isPortOpen()) output.closePort();
    },
  };
}
