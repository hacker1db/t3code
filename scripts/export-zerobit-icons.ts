#!/usr/bin/env node
// Zerobit Code: renders the shipped icons from assets/zerobit/source into
// assets/zerobit/{prod,nightly,dev} and apps/web/public (`--check` only verifies them).
// macOS only (`sips`, `swift`). Run with `vp run icons:zerobit` or `icons:zerobit:check`.

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  DEVELOPMENT_PUBLIC_ICON_OVERRIDES,
  ZEROBIT_ICON_FILE_NAMES,
  ZEROBIT_ICON_VARIANT_DIRECTORIES,
} from "./lib/brand-assets.ts";
import { encodePngIco, WINDOWS_ICON_SIZES } from "./lib/icon-export.ts";

const SOURCE_DIRECTORY = "assets/zerobit/source";
const MACOS_ICON_RENDERER = "scripts/lib/zerobit-macos-icon.swift";

type ZerobitIconVariant = keyof typeof ZEROBIT_ICON_VARIANT_DIRECTORIES;

/** Approved full-bleed 1024px artwork per variant, and the Icon Composer fill behind it. */
const VARIANT_SOURCES: Record<ZerobitIconVariant, { readonly png: string; readonly fill: string }> =
  {
    production: {
      png: "zerobit-stable-1024.png",
      fill: "display-p3:0.12941,0.13725,0.21569,1.00000",
    },
    nightly: {
      png: "zerobit-nightly-1024.png",
      fill: "display-p3:0.12941,0.08627,0.14902,1.00000",
    },
    development: {
      png: "zerobit-dev-1024.png",
      fill: "display-p3:0.07451,0.25098,0.50980,1.00000",
    },
  };

const ICON_COMPOSER_ARTWORK = "artwork.png";

/**
 * One opaque layer, without glass, shadow or translucency, so iOS shows the approved artwork as
 * drawn; iOS applies its own mask.
 */
function iconComposerDocument(fill: string): string {
  const document = {
    fill: { solid: fill },
    groups: [
      {
        layers: [
          {
            glass: false,
            "image-name": ICON_COMPOSER_ARTWORK,
            name: "Artwork",
            position: { scale: 1, "translation-in-points": [0, 0] },
          },
        ],
        shadow: { kind: "none", opacity: 0 },
        translucency: { enabled: false, value: 0 },
      },
    ],
    "supported-platforms": { circles: ["watchOS"], squares: "shared" },
  };
  // Arrays of plain values on one line, as the repository's formatter writes them.
  const json = JSON.stringify(document, null, 2).replace(
    /\[\s+([^[\]{}]*?)\s+\]/g,
    (_match, items: string) => `[${items.split(/,\s+/).join(", ")}]`,
  );
  return `${json}\n`;
}

class ZerobitIconCommandError extends Schema.TaggedError<ZerobitIconCommandError>()(
  "ZerobitIconCommandError",
  { command: Schema.String, exitCode: Schema.Number },
) {
  override get message() {
    return `${this.command} exited with ${this.exitCode}.`;
  }
}

class ZerobitIconsStaleError extends Schema.TaggedError<ZerobitIconsStaleError>()(
  "ZerobitIconsStaleError",
  { paths: Schema.Array(Schema.String) },
) {
  override get message() {
    return `Zerobit icons are out of date; run node scripts/export-zerobit-icons.ts:\n${this.paths.join("\n")}`;
  }
}

const run = Effect.fn("exportZerobitIcons.run")(function* (
  command: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(command, args, { stdout: "ignore", stderr: "inherit" }),
  );
  const exitCode = Number(yield* child.exitCode);
  if (exitCode !== 0) {
    return yield* new ZerobitIconCommandError({ command, exitCode });
  }
});

const renderVariant = Effect.fn("exportZerobitIcons.renderVariant")(function* (
  repositoryRoot: string,
  temporaryDirectory: string,
  variant: ZerobitIconVariant,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const source = VARIANT_SOURCES[variant];
  const sourcePng = path.join(repositoryRoot, SOURCE_DIRECTORY, source.png);
  const artwork = Buffer.from(yield* fs.readFile(sourcePng));
  const directory = ZEROBIT_ICON_VARIANT_DIRECTORIES[variant];
  const target = (file: keyof typeof ZEROBIT_ICON_FILE_NAMES) =>
    `${directory}/${ZEROBIT_ICON_FILE_NAMES[file]}`;

  const resized = Effect.fn("exportZerobitIcons.resized")(function* (size: number) {
    const output = path.join(temporaryDirectory, `${variant}-${size}.png`);
    yield* run("sips", [
      "-s",
      "format",
      "png",
      "-z",
      String(size),
      String(size),
      sourcePng,
      "--out",
      output,
    ]);
    return Buffer.from(yield* fs.readFile(output));
  });

  const macOutput = path.join(temporaryDirectory, `${variant}-macos.png`);
  yield* run("swift", [path.join(repositoryRoot, MACOS_ICON_RENDERER), sourcePng, macOutput]);
  const ico = encodePngIco(
    yield* Effect.forEach(WINDOWS_ICON_SIZES, (size) =>
      resized(size).pipe(Effect.map((contents) => ({ size, contents }))),
    ),
  );
  const iconComposerProject = target("iconComposerProject");

  return new Map<string, Buffer>([
    [`${iconComposerProject}/icon.json`, Buffer.from(iconComposerDocument(source.fill))],
    [`${iconComposerProject}/Assets/${ICON_COMPOSER_ARTWORK}`, artwork],
    // iOS masks the full-bleed artwork itself; Linux shows it as drawn, as upstream's does.
    [target("iosPng"), artwork],
    [target("universalPng"), artwork],
    [target("macPng"), Buffer.from(yield* fs.readFile(macOutput))],
    [target("windowsIco"), ico],
    [target("webFaviconIco"), ico],
    [target("webFavicon16Png"), yield* resized(16)],
    [target("webFavicon32Png"), yield* resized(32)],
    [target("webAppleTouchIconPng"), yield* resized(180)],
    [target("webIcon192Png"), yield* resized(192)],
    [target("webIcon512Png"), yield* resized(512)],
  ]);
});

export const exportZerobitIcons = Effect.fn("exportZerobitIcons")(function* (checkOnly: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repositoryRoot = yield* path.fromFileUrl(new URL("..", import.meta.url));
  const temporaryDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "zerobit-icons-" });

  const generated = new Map<string, Buffer>();
  for (const variant of Object.keys(VARIANT_SOURCES) as Array<ZerobitIconVariant>) {
    yield* Console.log(`Rendering Zerobit ${variant} icons...`);
    for (const [relativePath, contents] of yield* renderVariant(
      repositoryRoot,
      temporaryDirectory,
      variant,
    )) {
      generated.set(relativePath, contents);
    }
  }
  // The web dev server and the boot splash use apps/web/public; builds overwrite it per channel.
  for (const override of DEVELOPMENT_PUBLIC_ICON_OVERRIDES) {
    const contents = generated.get(override.sourceRelativePath);
    if (contents === undefined) {
      return yield* Effect.die(new Error(`Missing generated icon ${override.sourceRelativePath}`));
    }
    generated.set(override.targetRelativePath, contents);
  }

  const stale: Array<string> = [];
  for (const [relativePath, contents] of generated) {
    const absolutePath = path.join(repositoryRoot, relativePath);
    const current =
      (yield* fs.exists(absolutePath)) &&
      Buffer.from(yield* fs.readFile(absolutePath)).equals(contents);
    if (current) continue;
    stale.push(relativePath);
    if (!checkOnly) {
      yield* fs.makeDirectory(path.dirname(absolutePath), { recursive: true });
      yield* fs.writeFile(absolutePath, contents);
    }
  }

  if (checkOnly && stale.length > 0) {
    return yield* new ZerobitIconsStaleError({ paths: stale });
  }
  yield* Console.log(
    checkOnly
      ? `All ${generated.size} Zerobit icon files are current.`
      : `Wrote ${stale.length} of ${generated.size} Zerobit icon files.`,
  );
});

const exportZerobitIconsCommand = Command.make(
  "export-zerobit-icons",
  {
    check: Flag.Boolean("check").pipe(
      Flag.withDescription("Verify the Zerobit icon files without modifying them."),
      Flag.withDefault(false),
    ),
  },
  ({ check }) => exportZerobitIcons(check).pipe(Effect.scoped),
).pipe(Command.withDescription("Render Zerobit Code's icons from assets/zerobit/source."));

if (import.meta.main) {
  Command.run(exportZerobitIconsCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
