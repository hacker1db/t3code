import { expect, it } from "@effect/vitest";
import * as Option from "effect/Option";
import { resolveDesktopBaseDir, resolveDesktopStateDir } from "./DesktopStatePaths.ts";

it("keeps fork state outside the stable home while honoring explicit overrides", () => {
  const input = {
    homeDirectory: "/Users/test",
    joinPath: (...parts: ReadonlyArray<string>) => parts.join("/"),
    t3Home: Option.none<string>(),
  };
  const baseDir = resolveDesktopBaseDir(input);
  expect(baseDir).toBe("/Users/test/.t3-hacker1db-nightly");
  expect(resolveDesktopStateDir({ ...input, baseDir, isDevelopment: false })).toBe(
    `${baseDir}/userdata`,
  );
  expect(resolveDesktopBaseDir({ ...input, t3Home: Option.some("/isolated") })).toBe("/isolated");
});
