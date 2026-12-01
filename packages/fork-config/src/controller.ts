// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Shared by the server and the Electron main process, which wrap it in their own Effect layers.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  decodeConfigValue,
  loadLuaConfig,
  type LuaConfigLocation,
  type LuaConfigSnapshot,
} from "./config.ts";
import type { ZerobitHostInfo } from "./hostApi.ts";
import { isLuaJsonTable, luaTable } from "./luaJson.ts";
import {
  applyOverrides,
  EMPTY_OVERRIDES,
  type EffectiveConfig,
  flattenOverrides,
  overridesPaths,
  type OverridesState,
  readOverridesMeta,
  reconcileOverrides,
  resetOverrides,
  setOverrides,
  writeOverridesFiles,
} from "./overrides.ts";
import { type LuaEvaluator, wasmoonEvaluator } from "./runtime.ts";
import type { LuaConfigDiagnostic } from "./schemaBridge.ts";

export const RELOAD_DEBOUNCE_MS = 100;
export const RELOAD_POLL_MS = 2000;

export interface LuaConfigState {
  /** `absent`: no init.lua, every caller behaves as without Lua. `error`: see diagnostics. */
  readonly status: "absent" | "loaded" | "error";
  readonly location: LuaConfigLocation;
  readonly overridesFile: string;
  /** The last config that loaded; kept while a later edit fails (last known good). */
  readonly snapshot: LuaConfigSnapshot | undefined;
  readonly overrides: OverridesState;
  /** init.lua with overrides.lua applied; undefined until a config has loaded once. */
  readonly effective: EffectiveConfig | undefined;
  readonly diagnostics: ReadonlyArray<LuaConfigDiagnostic>;
  /** Overrides the last load removed because init.lua changed under them. */
  readonly pruned: ReadonlyArray<{ readonly path: string; readonly reason: string }>;
  readonly revision: number;
}

export interface LuaConfigControllerOptions {
  readonly location: LuaConfigLocation;
  /** `<dataDir>/userdata`: overrides.lua lives here, never in the (dotfiles) config dir. */
  readonly userdataDir: string;
  readonly host: ZerobitHostInfo;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly evaluator?: LuaEvaluator | undefined;
  readonly debounceMs?: number | undefined;
  /** How often to compare file stamps, for changes a directory watch never reported. */
  readonly pollMs?: number | undefined;
}

/**
 * Loads init.lua and overrides.lua, keeps the last good config, applies UI writes and reloads
 * when a loaded file changes. One per process; servers and the desktop shell wrap it.
 */
export class LuaConfigController {
  private state: LuaConfigState;
  private overridesReadable = true;
  private readonly listeners = new Set<(state: LuaConfigState) => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly options: LuaConfigControllerOptions;

  constructor(options: LuaConfigControllerOptions) {
    this.options = options;
    this.state = {
      status: "absent",
      location: options.location,
      overridesFile: overridesPaths(options.userdataDir).overrides,
      snapshot: undefined,
      overrides: EMPTY_OVERRIDES,
      effective: undefined,
      diagnostics: [],
      pruned: [],
      revision: 0,
    };
  }

  get current(): LuaConfigState {
    return this.state;
  }

  subscribe(listener: (state: LuaConfigState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private serialize<A>(task: () => Promise<A>): Promise<A> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private publish(next: Omit<LuaConfigState, "revision">): LuaConfigState {
    this.state = { ...next, revision: this.state.revision + 1 };
    for (const listener of this.listeners) listener(this.state);
    return this.state;
  }

  private async readOverrides(): Promise<{
    readonly state: OverridesState;
    readonly diagnostics: ReadonlyArray<LuaConfigDiagnostic>;
  }> {
    const file = this.state.overridesFile;
    if (!NodeFS.existsSync(file)) {
      this.overridesReadable = true;
      return { state: EMPTY_OVERRIDES, diagnostics: [] };
    }
    const evaluator = this.options.evaluator ?? wasmoonEvaluator;
    const location = {
      entryFile: file,
      configDir: NodePath.dirname(file),
      explicit: true,
    };
    let loaded;
    try {
      const evaluation = await evaluator.evaluate({
        entryFile: file,
        host: { ...this.options.host, configDir: location.configDir },
        env: {},
      });
      loaded = decodeConfigValue(
        isLuaJsonTable(evaluation.value) ? evaluation.value : luaTable([]),
        location,
        [file],
      );
    } catch (cause) {
      loaded = {
        _tag: "Failed" as const,
        diagnostics: [
          {
            severity: "error" as const,
            message: cause instanceof Error ? cause.message : String(cause),
            file,
          },
        ],
      };
    }
    if (loaded._tag !== "Loaded") {
      this.overridesReadable = false;
      return {
        state: EMPTY_OVERRIDES,
        diagnostics:
          loaded._tag === "Failed"
            ? loaded.diagnostics.map((diagnostic) => ({
                ...diagnostic,
                severity: "warning" as const,
                message: `overrides.lua ignored: ${diagnostic.message}`,
              }))
            : [],
      };
    }
    this.overridesReadable = true;
    return {
      state: {
        entries: flattenOverrides(loaded.snapshot.sections as Record<string, unknown>),
        meta: readOverridesMeta(this.options.userdataDir),
      },
      diagnostics: [],
    };
  }

  /** Re-reads both files. A failed init.lua keeps the previous config and reports why. */
  reload(): Promise<LuaConfigState> {
    return this.serialize(async () => {
      const load = await loadLuaConfig({
        location: this.options.location,
        host: this.options.host,
        env: this.options.env,
        evaluator: this.options.evaluator,
      });
      if (load._tag === "Absent") {
        return this.publish({
          ...this.state,
          status: "absent",
          snapshot: undefined,
          effective: undefined,
          overrides: EMPTY_OVERRIDES,
          diagnostics: [],
          pruned: [],
        });
      }
      const overrides = await this.readOverrides();
      if (load._tag === "Failed") {
        const snapshot = this.state.snapshot;
        return this.publish({
          ...this.state,
          status: "error",
          overrides: overrides.state,
          effective:
            snapshot === undefined ? undefined : applyOverrides(snapshot, overrides.state.entries),
          diagnostics: [...load.diagnostics, ...overrides.diagnostics],
          pruned: [],
        });
      }
      const reconciled = reconcileOverrides(overrides.state, load.snapshot);
      if (reconciled.pruned.length > 0 && this.overridesReadable) {
        writeOverridesFiles(this.options.userdataDir, reconciled.state);
      }
      return this.publish({
        ...this.state,
        status: "loaded",
        snapshot: load.snapshot,
        overrides: reconciled.state,
        effective: applyOverrides(load.snapshot, reconciled.state.entries),
        diagnostics: [...load.snapshot.warnings, ...overrides.diagnostics],
        pruned: reconciled.pruned,
      });
    });
  }

  private mutateOverrides(update: (state: OverridesState) => OverridesState) {
    return this.serialize(async () => {
      const snapshot = this.state.snapshot;
      if (snapshot === undefined) throw new Error("init.lua has not loaded");
      if (!this.overridesReadable) {
        throw new Error(`${this.state.overridesFile} could not be read; fix or remove it first`);
      }
      const next = update(this.state.overrides);
      writeOverridesFiles(this.options.userdataDir, next);
      return this.publish({
        ...this.state,
        overrides: next,
        effective: applyOverrides(snapshot, next.entries),
        pruned: [],
      });
    });
  }

  /** UI writes: throws `LockedByInitLuaError` for a path under `zerobit.lock()`. */
  writeOverrides(writes: ReadonlyArray<{ readonly path: string; readonly value: unknown }>) {
    return this.mutateOverrides((state) => {
      const snapshot = this.state.snapshot;
      if (snapshot === undefined) return state;
      return setOverrides(state, writes, snapshot);
    });
  }

  resetOverrides(paths?: ReadonlyArray<string>) {
    return this.mutateOverrides((state) => resetOverrides(state, paths));
  }

  /** Directories to watch: each loaded file's, both as written and after symlinks resolve. */
  watchedDirectories(): string[] {
    const files = new Set<string>([
      this.options.location.entryFile,
      ...(this.state.snapshot?.files ?? []),
      this.state.overridesFile,
    ]);
    const directories = new Set<string>([NodePath.dirname(this.options.location.configDir)]);
    for (const file of files) {
      directories.add(NodePath.dirname(file));
      try {
        directories.add(NodePath.dirname(NodeFS.realpathSync(file)));
      } catch {
        // Not created yet; its directory is enough.
      }
    }
    return [...directories].filter((directory) => NodeFS.existsSync(directory));
  }

  private fingerprint(): string {
    const files = [
      this.options.location.entryFile,
      ...(this.state.snapshot?.files ?? []),
      this.state.overridesFile,
    ];
    return files
      .map((file) => {
        try {
          const stat = NodeFS.statSync(file);
          return `${file}:${stat.mtimeMs}:${stat.size}`;
        } catch {
          return `${file}:-`;
        }
      })
      .join("|");
  }

  private watchedNames(): Set<string> {
    const names = new Set<string>([NodePath.basename(this.options.location.configDir)]);
    for (const file of [
      this.options.location.entryFile,
      ...(this.state.snapshot?.files ?? []),
      this.state.overridesFile,
    ]) {
      names.add(NodePath.basename(file));
    }
    return names;
  }

  /**
   * Reloads 100 ms after the last change to a loaded file. Watches parent directories, which
   * survive editors' write-and-rename saves and dotfiles symlinks being repointed.
   */
  watch(onReload?: (state: LuaConfigState) => void): () => void {
    const debounceMs = this.options.debounceMs ?? RELOAD_DEBOUNCE_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let watchers: NodeFS.FSWatcher[] = [];
    let closed = false;
    let watchedKey = "";
    let names = new Set<string>();
    // Only rebuilt when the set changes, so a save landing mid-reload is never missed.
    const rewatch = () => {
      if (closed) return;
      const directories = this.watchedDirectories();
      const nextNames = this.watchedNames();
      const key = JSON.stringify([directories, [...nextNames].toSorted()]);
      names = nextNames;
      if (key === watchedKey) return;
      watchedKey = key;
      for (const watcher of watchers) watcher.close();
      watchers = [];
      for (const directory of directories) {
        try {
          const watcher = NodeFS.watch(directory, (_event, name) => {
            if (name !== null && !names.has(NodePath.basename(String(name)))) return;
            schedule();
          });
          watcher.on("error", () => undefined);
          watchers.push(watcher);
        } catch {
          // A directory that vanished between the check and the watch.
        }
      }
    };
    const schedule = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        const before = this.fingerprint();
        void this.reload().then((state) => {
          rewatch();
          onReload?.(state);
          // Watchers coalesce bursts; a save that landed during the reload gets its own.
          if (!closed && this.fingerprint() !== before) schedule();
        });
      }, debounceMs);
    };
    rewatch();
    // fs.watch can drop events (FSEvents starts late, network and container mounts); a cheap
    // stat of the few loaded files catches what it missed.
    let lastSeen = this.fingerprint();
    const poll = setInterval(() => {
      const now = this.fingerprint();
      if (now !== lastSeen && timer === undefined) schedule();
      lastSeen = now;
    }, this.options.pollMs ?? RELOAD_POLL_MS);
    poll.unref?.();
    return () => {
      closed = true;
      clearInterval(poll);
      if (timer !== undefined) clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
      watchers = [];
    };
  }
}
