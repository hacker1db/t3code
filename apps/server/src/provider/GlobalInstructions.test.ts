import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { readGlobalInstructions, globalInstructionContext } from "./GlobalInstructions.ts";

it.effect("rereads shared instruction files and honors separate provider paths", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-global-instructions-" });
    yield* fs.makeDirectory(`${home}/.config/t3code-fork`, { recursive: true });
    yield* fs.writeFileString(
      `${home}/.config/t3code-fork/instructions.json`,
      JSON.stringify({ agentsFile: "~/agents.md", claudeFile: "~/claude.md" }),
    );
    yield* fs.writeFileString(`${home}/agents.md`, "first policy");
    yield* fs.writeFileString(`${home}/claude.md`, "Claude policy");
    const read = (provider: "codex" | "claude") =>
      readGlobalInstructions(provider).pipe(
        Effect.provideService(HostProcess.HomeDirectory, home),
        // The test setup points the config elsewhere; this test reads the home default.
        Effect.provideService(HostProcess.Environment, {}),
      );
    assert.include(yield* read("codex"), "first policy");
    yield* fs.writeFileString(`${home}/agents.md`, "updated policy");
    assert.include(yield* read("codex"), "updated policy");
    assert.include(yield* read("claude"), "Claude policy");
    yield* fs.remove(`${home}/agents.md`);
    assert.include(yield* read("codex"), "Global instruction file unavailable");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it("keeps UTF-8 instruction chunks below Codex's context limit without losing text", () => {
  const text = "policy 😀 ".repeat(1000);
  const chunks = Object.values(globalInstructionContext(text));
  assert.equal(chunks.map((chunk) => chunk.value).join(""), text);
  assert.isTrue(chunks.every((chunk) => Buffer.byteLength(chunk.value) <= 3500));
});
