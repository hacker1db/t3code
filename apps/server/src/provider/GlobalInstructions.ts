import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";

const decodeInstructionsConfig = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      agentsFile: Schema.optionalKey(Schema.String),
      claudeFile: Schema.optionalKey(Schema.String),
      extraInstructions: Schema.optionalKey(Schema.String),
    }),
  ),
);

/** Names another config file in place of `~/.config/t3code-fork/instructions.json`. */
export const GLOBAL_INSTRUCTIONS_CONFIG_ENV = "T3CODE_FORK_INSTRUCTIONS";

/**
 * Personal instructions injected into each turn, read from
 * `~/.config/t3code-fork/instructions.json` (or the file `T3CODE_FORK_INSTRUCTIONS` names):
 * `{ "agentsFile": "~/…/AGENTS.md", "claudeFile": "~/…", "extraInstructions": "…" }`.
 * Nothing is injected unless that file names something; there are no built-in paths.
 */
export const readGlobalInstructions = Effect.fn("readGlobalInstructions")(function* (
  provider: "codex" | "claude",
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const configOverride = (yield* HostProcess.Environment)[GLOBAL_INSTRUCTIONS_CONFIG_ENV]?.trim();
  const configPath = configOverride
    ? configOverride.replace(/^~(?=\/)/, home)
    : path.join(home, ".config/t3code-fork/instructions.json");
  const configText = yield* fs.readFileString(configPath).pipe(Effect.orElseSucceed(() => "{}"));
  const config = yield* decodeInstructionsConfig(configText).pipe(
    Effect.orElseSucceed(
      () => ({}) as { agentsFile?: string; claudeFile?: string; extraInstructions?: string },
    ),
  );

  const sections: string[] = [];
  const configured = config[provider === "codex" ? "agentsFile" : "claudeFile"];
  if (typeof configured === "string" && configured.trim() !== "") {
    const file = configured.trim().replace(/^~(?=\/)/, home);
    const text = yield* fs
      .readFileString(file)
      .pipe(
        Effect.orElseSucceed(
          () =>
            `Global instruction file unavailable: ${file}. Tell the user to fix agentsFile/claudeFile in ${configPath}.`,
        ),
      );
    sections.push(`Global instructions from ${file}:\n${text}`);
  }
  const extra = config.extraInstructions?.trim();
  if (extra) sections.push(extra);
  return sections.join("\n\n");
});

export function globalInstructionContext(text: string) {
  const chunks: string[] = [];
  let chunk = "";
  for (const character of text) {
    if (Buffer.byteLength(chunk + character) > 3500) {
      chunks.push(chunk);
      chunk = "";
    }
    chunk += character;
  }
  if (chunk) chunks.push(chunk);
  return Object.fromEntries(
    chunks.map((value, index) => [
      `personal_instructions_${String(index).padStart(4, "0")}`,
      { kind: "application" as const, value },
    ]),
  );
}
