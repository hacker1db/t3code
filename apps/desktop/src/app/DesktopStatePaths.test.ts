import { expect, it } from "@effect/vitest";
import * as Option from "effect/Option";
import { resolveDesktopBaseDir, resolveDesktopStateDir } from "./DesktopStatePaths.ts";

it("keeps Zerobit state out of stock T3 Code's home while honoring explicit overrides", () => {
  const input = {
    homeDirectory: "/Users/test",
    joinPath: (...parts: ReadonlyArray<string>) => parts.join("/"),
    t3Home: Option.none<string>(),
    platform: "darwin" as const,
  };
  const baseDir = resolveDesktopBaseDir(input);
  expect(baseDir).toBe("/Users/test/Library/Application Support/Zerobit Code");
  expect(resolveDesktopBaseDir({ ...input, forkChannel: "nightly" })).toBe(
    "/Users/test/Library/Application Support/Zerobit Code Nightly",
  );
  expect(resolveDesktopBaseDir({ ...input, platform: "linux" })).toBe(
    "/Users/test/.local/share/zerobit-code",
  );
  expect(resolveDesktopStateDir({ ...input, baseDir, isDevelopment: false })).toBe(
    `${baseDir}/userdata`,
  );
  expect(resolveDesktopBaseDir({ ...input, t3Home: Option.some("/isolated") })).toBe("/isolated");
});
