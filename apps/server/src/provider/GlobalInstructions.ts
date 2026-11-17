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
    }),
  ),
);

export const readGlobalInstructions = Effect.fn("readGlobalInstructions")(function* (
  provider: "codex" | "claude",
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const configPath = path.join(home, ".config/t3code-fork/instructions.json");
  const configText = yield* fs.readFileString(configPath).pipe(Effect.orElseSucceed(() => "{}"));
  const config = yield* decodeInstructionsConfig(configText).pipe(
    Effect.orElseSucceed(() => ({ agentsFile: undefined, claudeFile: undefined })),
  );

  const configured = config[provider === "codex" ? "agentsFile" : "claudeFile"];
  const file =
    typeof configured === "string" && configured.trim() !== ""
      ? configured.replace(/^~(?=\/)/, home)
      : path.join(home, "Developer/dotfiles/main/global/AGENTS.md");
  const text = yield* fs
    .readFileString(file)
    .pipe(
      Effect.orElseSucceed(
        () => `Global instruction file unavailable: ${file}. Tell the user this path needs fixing.`,
      ),
    );
  return `Global instructions from ${file}:
${text}

Use git-bare-clone for repository clones. Use the Worktrunk wt CLI to create worktrees. Keep worktrees under the repository container, with each checkout in its own branch folder. Do not initialize Git in a bare repository container. Resolve its linked worktree first.`;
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
