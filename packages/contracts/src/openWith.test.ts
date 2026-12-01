import { describe, expect, it } from "@effect/vitest";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import {
  isOpenWithBundleId,
  OPEN_WITH_RECENT_LIMIT,
  OpenPathWithApplicationInput,
  OpenWithApplication,
  rememberOpenWithApplication,
} from "./openWith.ts";

const decodes = (schema: Schema.Top, value: unknown) =>
  Exit.isSuccess(Schema.decodeUnknownExit(schema as Schema.Codec<unknown>)(value));

describe("isOpenWithBundleId", () => {
  it("accepts reverse-DNS identifiers", () => {
    expect(isOpenWithBundleId("com.apple.TextEdit")).toBe(true);
    expect(isOpenWithBundleId("no.mifi.losslesscut-mac")).toBe(true);
  });

  it("rejects flags, paths, spaces and shell characters", () => {
    for (const value of [
      "",
      "-a",
      "--args",
      "/Applications/X.app",
      "com.x y",
      "com.x;rm",
      "a\nb",
    ]) {
      expect(isOpenWithBundleId(value)).toBe(false);
    }
  });
});

describe("Open with schemas", () => {
  it("rejects a bundle id that could read as an option", () => {
    expect(decodes(OpenWithApplication, { name: "X", bundleId: "com.example.x" })).toBe(true);
    expect(decodes(OpenWithApplication, { name: "X", bundleId: "-n" })).toBe(false);
    expect(
      decodes(OpenPathWithApplicationInput, { path: "/tmp/a", application: { bundleId: "-W" } }),
    ).toBe(false);
  });

  it("accepts a null application, meaning the default app", () => {
    expect(decodes(OpenPathWithApplicationInput, { path: "/tmp/a", application: null })).toBe(true);
    expect(decodes(OpenPathWithApplicationInput, { path: "", application: null })).toBe(false);
  });
});

describe("rememberOpenWithApplication", () => {
  const app = (name: string, bundleId?: string) => ({
    name,
    path: `/Applications/${name}.app`,
    ...(bundleId ? { bundleId } : {}),
  });

  it("moves a picked app to the front without duplicating it", () => {
    const recent = [app("A", "a.a"), app("B", "b.b"), app("C")];
    expect(rememberOpenWithApplication(recent, app("B", "b.b")).map((entry) => entry.name)).toEqual(
      ["B", "A", "C"],
    );
    expect(
      rememberOpenWithApplication(recent, { name: "C", path: "/Applications/C.app" }).map(
        (entry) => entry.name,
      ),
    ).toEqual(["C", "A", "B"]);
  });

  it("matches a moved app by bundle id", () => {
    const moved = { name: "A", path: "/Users/me/Applications/A.app", bundleId: "a.a" };
    expect(rememberOpenWithApplication([app("A", "a.a"), app("B")], moved)).toEqual([
      moved,
      app("B"),
    ]);
  });

  it("keeps at most the recent limit", () => {
    const recent = Array.from({ length: OPEN_WITH_RECENT_LIMIT }, (_, index) => app(`App${index}`));
    const next = rememberOpenWithApplication(recent, app("New"));
    expect(next).toHaveLength(OPEN_WITH_RECENT_LIMIT);
    expect(next[0]?.name).toBe("New");
    expect(next.at(-1)?.name).toBe(`App${OPEN_WITH_RECENT_LIMIT - 2}`);
  });
});
