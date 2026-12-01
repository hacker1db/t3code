// @effect-diagnostics nodeBuiltinImport:off -- `config edit` hands the terminal to $EDITOR, and
// the Lua controller and migration planner read and write files synchronously.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { CLI_NAME } from "@t3tools/brand";
import {
  applyOverrides,
  type ConfigSectionName,
  currentHostInfo,
  formatDiagnostic,
  isSecretPath,
  generateLuaLsStubs,
  loadLuaConfig,
  LuaConfigController,
  type LuaConfigDiagnostic,
  type LuaConfigLocation,
  luaModule,
  planMigration,
  REDACTED,
  redactSecrets,
  resolveConfigLocation,
  toLua,
  writeMigration,
} from "@t3tools/fork-config";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag } from "effect/cli";

import * as ServerConfig from "../config.ts";
import { resolveBaseDir } from "../os-jank.ts";
import { baseDirFlag } from "./config.ts";

export class LuaConfigCheckError extends Schema.TaggedError<LuaConfigCheckError>()(
  "LuaConfigCheckError",
  { summary: Schema.String },
) {
  override get message(): string {
    return this.summary;
  }
}

const configFlag = Flag.String("config").pipe(
  Flag.withDescription(
    "init.lua (or its directory) to use instead of ZEROBIT_CONFIG or the default.",
  ),
  Flag.optional,
);
const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Print JSON."),
  Flag.withDefault(false),
);
const envHome = Config.String("T3CODE_HOME").pipe(Config.option);

const toJson = (value: unknown): string => JSON.stringify(value, null, 2);

/** A diagnostic as printed: the issue text can quote the value, so a secret path hides it. */
export function printableDiagnostic(diagnostic: LuaConfigDiagnostic): LuaConfigDiagnostic {
  return diagnostic.path !== undefined && isSecretPath(diagnostic.path)
    ? { ...diagnostic, message: "invalid value (not shown: it looks like a secret)" }
    : diagnostic;
}

export function renderDump(value: unknown, json: boolean): string {
  const redacted = redactSecrets(value);
  return json ? toJson(redacted) : luaModule(redacted).trimEnd();
}

export interface OverrideDiffRow {
  readonly path: string;
  readonly init: unknown;
  readonly override: unknown;
}

export function renderDiff(rows: ReadonlyArray<OverrideDiffRow>, json: boolean): string {
  const safe = rows.map((row) => {
    const key = row.path.split(".").at(-1);
    return {
      path: row.path,
      init: redactSecrets(row.init, key),
      override: redactSecrets(row.override, key),
    };
  });
  if (json) return toJson(safe);
  if (safe.length === 0) return "No app overrides; init.lua is in effect as written.";
  return safe
    .map(
      (row) =>
        `${row.path}\n  init.lua:  ${toLua(row.init, "  ")}\n  overrides: ${toLua(row.override, "  ")}`,
    )
    .join("\n");
}

/** The promoted module; `redacted` for printing, plain for the file --to writes. */
export function renderPromotion(entries: Readonly<Record<string, unknown>>, redacted: boolean) {
  const sections = applyOverrides({ sections: {}, locks: [] }, entries).sections;
  return luaModule(redacted ? redactSecrets(sections) : sections, [
    "Promoted from overrides.lua; merge with zerobit.merge(config, require(...)).",
  ]);
}

/** Generated Lua as printed by `migrate`: string values under secret-looking keys are hidden. */
export function redactLuaSource(source: string): string {
  return source.replace(
    /^(\s*)(\[?"?([A-Za-z_][\w-]*)"?\]?)(\s*=\s*)"(?:[^"\\]|\\.)+"/gm,
    (line, indent: string, key: string, name: string, equals: string) =>
      isSecretPath(name) ? `${indent}${key}${equals}"${REDACTED}"` : line,
  );
}

function describePath(path: string): string {
  try {
    const real = NodeFS.realpathSync(path);
    return real === path ? path : `${path} -> ${real}`;
  } catch {
    return `${path} (missing)`;
  }
}

/** Paths and host facts for every `config` subcommand: the same ones the server resolves. */
const resolveContext = Effect.fn("configLua.resolveContext")(function* (input: {
  readonly baseDir: Option.Option<string>;
  readonly config: Option.Option<string>;
}) {
  const env = yield* HostProcess.Environment;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const home = Option.filter(yield* envHome, (value) => value.trim().length > 0);
  const configuredBaseDir = Option.orElse(input.baseDir, () => home);
  const baseDir = yield* resolveBaseDir(Option.getOrUndefined(configuredBaseDir));
  const paths = yield* ServerConfig.deriveServerPaths(baseDir, undefined, {
    baseDirIsExplicit: Option.isSome(configuredBaseDir),
  });
  const userdataDir = NodePath.dirname(paths.settingsPath);
  const location: LuaConfigLocation = resolveConfigLocation({
    env,
    homeDirectory,
    platform,
    override: Option.getOrUndefined(input.config),
  });
  const host = currentHostInfo({
    platform,
    arch,
    configDir: location.configDir,
    dataDir: baseDir,
    homeDirectory,
  });
  return {
    env,
    homeDirectory,
    baseDir,
    userdataDir,
    location,
    host,
    typesFile: NodePath.join(baseDir, "types", "zerobit.d.lua"),
    controller: () => new LuaConfigController({ location, userdataDir, host, env }),
  };
});

const printDiagnostics = (diagnostics: ReadonlyArray<LuaConfigDiagnostic>) =>
  Effect.forEach(
    diagnostics,
    (diagnostic) =>
      Console.log(`${diagnostic.severity}: ${formatDiagnostic(printableDiagnostic(diagnostic))}`),
    { discard: true },
  );

const commonFlags = { baseDir: baseDirFlag, config: configFlag };

const pathCommand = Command.make("path", { ...commonFlags, json: jsonFlag }).pipe(
  Command.withDescription("Print where init.lua, overrides.lua and the LuaLS types live."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const context = yield* resolveContext(flags);
      const overrides = NodePath.join(context.userdataDir, "overrides.lua");
      const entries = {
        entry: context.location.entryFile,
        configDir: context.location.configDir,
        overrides,
        types: context.typesFile,
      };
      if (flags.json) {
        yield* Console.log(toJson(entries));
        return;
      }
      for (const [name, path] of Object.entries(entries)) {
        yield* Console.log(`${name.padEnd(10)} ${describePath(path)}`);
      }
    }),
  ),
);

const checkCommand = Command.make("check", {
  ...commonFlags,
  json: jsonFlag,
  strict: Flag.Boolean("strict").pipe(
    Flag.withDescription("Fail on warnings too."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription("Evaluate init.lua and overrides.lua and validate every section."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const context = yield* resolveContext(flags);
      const state = yield* Effect.promise(() => context.controller().reload());
      if (flags.json) {
        yield* Console.log(
          toJson({
            status: state.status,
            entry: context.location.entryFile,
            diagnostics: state.diagnostics.map(printableDiagnostic),
          }),
        );
      } else if (state.status === "absent") {
        yield* Console.log(
          `No init.lua at ${context.location.entryFile}; settings come from JSON.`,
        );
      } else {
        yield* printDiagnostics(state.diagnostics);
        if (state.status === "loaded") {
          const sections = Object.keys(state.snapshot?.sections ?? {}).join(", ") || "none";
          yield* Console.log(
            `ok: ${context.location.entryFile} (${state.snapshot?.files.length ?? 0} files; sections: ${sections}; ${Object.keys(state.overrides.entries).length} UI overrides)`,
          );
        }
      }
      const errors = state.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
      if (state.status === "error" || errors.length > 0) {
        return yield* new LuaConfigCheckError({
          summary: `${CLI_NAME} config check: init.lua has errors`,
        });
      }
      if (flags.strict && state.diagnostics.length > 0) {
        return yield* new LuaConfigCheckError({
          summary: `${CLI_NAME} config check: warnings under --strict`,
        });
      }
    }),
  ),
);

const editCommand = Command.make("edit", {
  ...commonFlags,
  section: Argument.String("section").pipe(Argument.optional),
}).pipe(
  Command.withDescription(
    "Open init.lua (or lua/<section>.lua) in $VISUAL or $EDITOR, then check it.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const context = yield* resolveContext(flags);
      const section = Option.getOrUndefined(flags.section);
      const sectionFile =
        section === undefined
          ? undefined
          : NodePath.join(context.location.configDir, "lua", `${section}.lua`);
      const file =
        sectionFile !== undefined && NodeFS.existsSync(sectionFile)
          ? sectionFile
          : context.location.entryFile;
      const editor = context.env.VISUAL || context.env.EDITOR || "vi";
      NodeChildProcess.spawnSync(editor, [file], { stdio: "inherit", shell: true });
      const state = yield* Effect.promise(() => context.controller().reload());
      yield* printDiagnostics(state.diagnostics);
      if (state.status === "loaded") yield* Console.log(`ok: ${file}`);
    }),
  ),
);

const viewFlags = {
  ...commonFlags,
  json: jsonFlag,
  lua: Flag.Boolean("lua").pipe(
    Flag.withDescription("Print Lua (the default)."),
    Flag.withDefault(false),
  ),
  user: Flag.Boolean("user").pipe(
    Flag.withDescription("Only init.lua, without overrides.lua."),
    Flag.withDefault(false),
  ),
  overrides: Flag.Boolean("overrides").pipe(
    Flag.withDescription("Only overrides.lua."),
    Flag.withDefault(false),
  ),
  section: Flag.String("section").pipe(
    Flag.withDescription("One section, such as client."),
    Flag.optional,
  ),
};

const dumpCommand = Command.make("dump", viewFlags).pipe(
  Command.withDescription("Print the resolved Lua config (secrets redacted)."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const context = yield* resolveContext(flags);
      const state = yield* Effect.promise(() => context.controller().reload());
      if (state.snapshot === undefined) {
        yield* printDiagnostics(state.diagnostics);
        return yield* new LuaConfigCheckError({
          summary:
            state.status === "absent"
              ? `No init.lua at ${context.location.entryFile}`
              : "init.lua has errors; see above",
        });
      }
      const sections: Partial<Record<ConfigSectionName, unknown>> = flags.overrides
        ? applyOverrides({ sections: {}, locks: [] }, state.overrides.entries).sections
        : flags.user
          ? state.snapshot.sections
          : (state.effective?.sections ?? state.snapshot.sections);
      const section = Option.getOrUndefined(flags.section);
      const value =
        section === undefined ? sections : (sections[section as ConfigSectionName] ?? null);
      yield* Console.log(renderDump(value, flags.json));
    }),
  ),
);

const diffCommand = Command.make("diff", { ...commonFlags, json: jsonFlag }).pipe(
  Command.withDescription("Show each app override next to the init.lua value it replaces."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const context = yield* resolveContext(flags);
      const state = yield* Effect.promise(() => context.controller().reload());
      const init = applyOverrides(state.snapshot ?? { sections: {}, locks: [] }, {});
      const rows = Object.entries(state.overrides.entries).map(([path, value]) => {
        const [section, key] = path.split(/\.(.*)/s) as [ConfigSectionName, string | undefined];
        const base = init.sections[section];
        const initValue =
          key === undefined
            ? base
            : base !== null && typeof base === "object"
              ? (base as Record<string, unknown>)[key]
              : undefined;
        return { path, init: initValue ?? null, override: value };
      });
      yield* Console.log(renderDiff(rows, flags.json));
    }),
  ),
);

const promoteCommand = Command.make("promote", {
  ...commonFlags,
  keys: Flag.String("keys").pipe(
    Flag.withDescription("Comma-separated override paths."),
    Flag.optional,
  ),
  to: Flag.String("to").pipe(
    Flag.withDescription("Write a Lua module (inside the config dir) and clear what it holds."),
    Flag.optional,
  ),
  dryRun: Flag.Boolean("dry-run").pipe(
    Flag.withDescription("Print only; change nothing."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription("Fold app overrides into Lua you can merge into init.lua."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const context = yield* resolveContext(flags);
      const controller = context.controller();
      const state = yield* Effect.promise(() => controller.reload());
      const wanted = Option.map(flags.keys, (keys) => keys.split(",").map((key) => key.trim()));
      const entries = Object.fromEntries(
        Object.entries(state.overrides.entries).filter(
          ([path]) => Option.isNone(wanted) || wanted.value.includes(path),
        ),
      );
      if (Option.isNone(flags.to) || flags.dryRun) {
        yield* Console.log(renderPromotion(entries, true).trimEnd());
        return;
      }
      const source = renderPromotion(entries, false);
      const target = NodePath.resolve(context.location.configDir, flags.to.value);
      if (NodePath.relative(context.location.configDir, target).startsWith("..")) {
        return yield* new LuaConfigCheckError({
          summary: `--to must stay inside ${context.location.configDir}`,
        });
      }
      NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
      NodeFS.writeFileSync(target, source);
      yield* Effect.promise(() => controller.resetOverrides(Object.keys(entries)));
      yield* Console.log(`Wrote ${target} and cleared ${Object.keys(entries).length} overrides.`);
    }),
  ),
);

const resetCommand = Command.make("reset-overrides", {
  ...commonFlags,
  key: Flag.String("key").pipe(
    Flag.withDescription("One override path, such as client.diffLayout."),
    Flag.optional,
  ),
  all: Flag.Boolean("all").pipe(Flag.withDescription("Every override."), Flag.withDefault(false)),
}).pipe(
  Command.withDescription("Drop app overrides so init.lua's values apply again."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      if (Option.isNone(flags.key) && !flags.all) {
        return yield* new LuaConfigCheckError({ summary: "Pass --key <path> or --all." });
      }
      const context = yield* resolveContext(flags);
      const controller = context.controller();
      const state = yield* Effect.promise(() => controller.reload());
      if (state.snapshot === undefined) {
        return yield* new LuaConfigCheckError({
          summary: "init.lua must load before overrides can be reset.",
        });
      }
      const next = yield* Effect.promise(() =>
        controller.resetOverrides(Option.isSome(flags.key) ? [flags.key.value] : undefined),
      );
      yield* Console.log(`${Object.keys(next.overrides.entries).length} overrides remain.`);
    }),
  ),
);

const typesCommand = Command.make("types", {
  ...commonFlags,
  out: Flag.String("out").pipe(
    Flag.withDescription("Where to write zerobit.d.lua."),
    Flag.optional,
  ),
  initLuarc: Flag.Boolean("init-luarc").pipe(
    Flag.withDescription("Also write .luarc.json in the config dir if it has none."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription("Generate LuaLS annotations (zerobit.d.lua) from the settings schemas."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const context = yield* resolveContext(flags);
      const out = Option.getOrElse(flags.out, () => context.typesFile);
      NodeFS.mkdirSync(NodePath.dirname(out), { recursive: true });
      NodeFS.writeFileSync(out, generateLuaLsStubs());
      yield* Console.log(`Wrote ${out}`);
      if (flags.initLuarc) {
        const luarc = NodePath.join(context.location.configDir, ".luarc.json");
        if (NodeFS.existsSync(luarc)) {
          yield* Console.log(`Kept existing ${luarc}`);
        } else {
          NodeFS.mkdirSync(context.location.configDir, { recursive: true });
          NodeFS.writeFileSync(
            luarc,
            `${toJson({ "runtime.version": "Lua 5.4", "workspace.library": [NodePath.dirname(out)], "diagnostics.globals": ["zerobit", "zb"] })}\n`,
          );
          yield* Console.log(`Wrote ${luarc}`);
        }
      }
    }),
  ),
);

const migrateCommand = Command.make("migrate", {
  ...commonFlags,
  fromUserdata: Flag.String("from-userdata").pipe(
    Flag.withDescription("A userdata directory to read (default: this install's)."),
    Flag.optional,
  ),
  fromT3: Flag.Boolean("from-t3").pipe(
    Flag.withDescription("Read stock T3 Code's ~/.t3/userdata."),
    Flag.withDefault(false),
  ),
  fromDotfiles: Flag.String("from-dotfiles").pipe(
    Flag.withDescription(
      "A dotfiles config/t3code directory (client-settings, keybindings, profiles, themes).",
    ),
    Flag.optional,
  ),
  out: Flag.String("out").pipe(
    Flag.withDescription("Output directory (default: the config dir)."),
    Flag.optional,
  ),
  write: Flag.Boolean("write").pipe(
    Flag.withDescription("Write the files; without it, print the plan."),
    Flag.withDefault(false),
  ),
  force: Flag.Boolean("force").pipe(
    Flag.withDescription("Overwrite without keeping .bak copies."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription(
    "Convert JSON settings into init.lua and lua/ modules. Never deletes the JSON.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const context = yield* resolveContext(flags);
      const userdataDir = flags.fromT3
        ? NodePath.join(context.homeDirectory, ".t3", "userdata")
        : (Option.getOrUndefined(flags.fromUserdata) ??
          (Option.isSome(flags.fromDotfiles) ? undefined : context.userdataDir));
      const plan = planMigration({
        userdataDir,
        dotfilesDir: Option.getOrUndefined(flags.fromDotfiles),
      });
      const outDir = Option.getOrElse(flags.out, () => context.location.configDir);

      // Check the generated config exactly as `config check` would, from a scratch copy.
      const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zerobit-migrate-"));
      const verification = yield* Effect.promise(() => {
        writeMigration(plan, scratch, { force: true });
        return loadLuaConfig({
          location: {
            entryFile: NodePath.join(scratch, "init.lua"),
            configDir: scratch,
            explicit: true,
          },
          host: { ...context.host, configDir: scratch },
          env: context.env,
        });
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => NodeFS.rmSync(scratch, { recursive: true, force: true })),
        ),
      );

      yield* Console.log(`Read: ${plan.read.length === 0 ? "nothing" : plan.read.join(", ")}`);
      for (const note of plan.notes) yield* Console.log(`note: ${note}`);
      if (verification._tag === "Failed") {
        yield* printDiagnostics(verification.diagnostics);
        return yield* new LuaConfigCheckError({
          summary: "The generated config does not check; nothing written.",
        });
      }
      if (!flags.write) {
        yield* Console.log(`\nPlan for ${outDir} (pass --write to write):`);
        for (const file of plan.files) {
          yield* Console.log(`\n--- ${file.path}\n${redactLuaSource(file.contents).trimEnd()}`);
        }
        return;
      }
      const written = writeMigration(plan, outDir, { force: flags.force });
      yield* Console.log(`Wrote:\n${written.map((file) => `  ${file}`).join("\n")}`);
    }),
  ),
);

export const configCommand = Command.make("config").pipe(
  Command.withDescription(
    "Inspect, check and migrate the Lua config (~/.config/zerobit-code/init.lua).",
  ),
  Command.withSubcommands([
    pathCommand,
    checkCommand,
    editCommand,
    dumpCommand,
    diffCommand,
    promoteCommand,
    resetCommand,
    typesCommand,
    migrateCommand,
  ]),
);
