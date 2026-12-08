import { BRAND_DARK_ONLY } from "@t3tools/brand";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

import type { LinuxColorScheme } from "./LinuxColorScheme.ts";

const { nativeTheme } = vi.hoisted(() => ({
  nativeTheme: { themeSource: "system" as "system" | "light" | "dark" },
}));

vi.mock("electron", () => ({ nativeTheme }));

import * as ElectronTheme from "./ElectronTheme.ts";

function setup() {
  nativeTheme.themeSource = "system";
  const portal: { report: (scheme: LinuxColorScheme) => void; stopped: boolean } = {
    report: () => undefined,
    stopped: false,
  };
  const watch = (onChange: (scheme: LinuxColorScheme) => void) => {
    portal.report = onChange;
    return {
      stop: () => {
        portal.stopped = true;
      },
    };
  };
  return { portal, watch };
}

describe("ElectronTheme", () => {
  it.effect("locks nativeTheme to dark in dark-only brand builds and ignores light/system", () =>
    Effect.gen(function* () {
      const { portal, watch } = setup();
      const theme = yield* ElectronTheme.makeWith(watch);

      if (BRAND_DARK_ONLY) {
        assert.equal(nativeTheme.themeSource, "dark");
        assert.isTrue(yield* theme.shouldUseDarkColors);

        yield* theme.setSource("light");
        assert.equal(nativeTheme.themeSource, "dark");

        yield* theme.setSource("system");
        portal.report("light");
        assert.equal(nativeTheme.themeSource, "dark");
        return;
      }

      yield* theme.setSource("system");
      portal.report("dark");
      assert.equal(nativeTheme.themeSource, "dark");
      portal.report("light");
      assert.equal(nativeTheme.themeSource, "light");
      portal.report(null);
      assert.equal(nativeTheme.themeSource, "system");
    }),
  );

  it.effect("keeps an explicit appearance over the desktop color scheme", () =>
    Effect.gen(function* () {
      const { portal, watch } = setup();
      const theme = yield* ElectronTheme.makeWith(watch);
      portal.report("dark");

      yield* theme.setSource("light");
      portal.report("dark");
      assert.equal(nativeTheme.themeSource, BRAND_DARK_ONLY ? "dark" : "light");

      yield* theme.setSource("system");
      assert.equal(nativeTheme.themeSource, "dark");
    }),
  );

  it.effect("stops following the desktop when the layer is released", () =>
    Effect.gen(function* () {
      const { portal, watch } = setup();
      yield* ElectronTheme.makeWith(watch).pipe(Effect.scoped);
      assert.equal(portal.stopped, !BRAND_DARK_ONLY);
    }),
  );

  it.effect("leaves the system appearance to Electron when the portal is unavailable", () =>
    Effect.gen(function* () {
      setup();
      const theme = yield* ElectronTheme.makeWith(() => {
        throw new Error("no session bus");
      });
      yield* theme.setSource("system");
      assert.equal(nativeTheme.themeSource, BRAND_DARK_ONLY ? "dark" : "system");
    }),
  );
});
