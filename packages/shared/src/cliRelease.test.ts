import { describe, expect, it } from "vite-plus/test";

import {
  cliArchiveTarCommand,
  desktopUpdateChannelOf,
  forkChannelOfVersion,
  forkCliCommandNames,
  newestCliReleaseVersion,
  parseChecksums,
  updateFeedFileName,
} from "./cliRelease.ts";
import { compareSemverVersions } from "./semver.ts";

describe("cliRelease", () => {
  it("parses sha256sum output including binary-mode markers", () => {
    const checksums = parseChecksums(
      [
        `${"a".repeat(64)}  t3-1.2.3-linux-x64.tar.gz`,
        `${"B".repeat(64)} *t3-1.2.3-win32-x64.zip`,
        "not a checksum line",
        "",
      ].join("\n"),
    );
    expect(checksums.get("t3-1.2.3-linux-x64.tar.gz")).toBe("a".repeat(64));
    expect(checksums.get("t3-1.2.3-win32-x64.zip")).toBe("b".repeat(64));
    expect(checksums.size).toBe(2);
  });

  it("extracts with the System32 bsdtar on Windows and plain tar elsewhere", () => {
    expect(cliArchiveTarCommand("linux", {})).toBe("tar");
    expect(cliArchiveTarCommand("win32", { SystemRoot: "D:\\Win" })).toBe(
      "D:\\Win\\System32\\tar.exe",
    );
    expect(cliArchiveTarCommand("win32", {})).toBe("C:\\Windows\\System32\\tar.exe");
  });

  it("picks the newest non-draft release on the requested channel", () => {
    const releases = [
      { tag_name: "v1.2.4-preview.20260912.9", draft: true },
      { tag_name: "v1.2.4-preview.20260912.8" },
      { tag_name: "v1.2.4-nightly.20260912.7" },
      { tag_name: "desktop-preview" },
      { tag_name: "v1.2.3" },
      { tag_name: "v1.2.3-nightly.20260911.2" },
    ];
    expect(newestCliReleaseVersion(releases, "preview")).toBe("1.2.4-preview.20260912.8");
    expect(newestCliReleaseVersion(releases, "nightly")).toBe("1.2.4-nightly.20260912.7");
    expect(newestCliReleaseVersion(releases, "stable")).toBe("1.2.3");
    expect(newestCliReleaseVersion([{ tag_name: "v1.2.3" }], "preview")).toBeUndefined();
  });
});

describe("Zerobit Code release channels", () => {
  const releases = [
    { tag_name: "v0.1.1-nightly.20261203.2" },
    { tag_name: "v0.1.1-nightly.20261203.1" },
    { tag_name: "v0.1.0" },
    { tag_name: "v0.1.0-nightly.20261201.1" },
  ];

  it("resolves the newest tag of each channel from the same release list", () => {
    expect(newestCliReleaseVersion(releases, "nightly")).toBe("0.1.1-nightly.20261203.2");
    expect(newestCliReleaseVersion(releases, "stable")).toBe("0.1.0");
  });

  it("maps nightly versions to the separate nightly install and its commands", () => {
    expect(forkChannelOfVersion("0.1.0-nightly.20261201.1")).toBe("nightly");
    expect(forkChannelOfVersion("0.1.0")).toBe("stable");
    // Preview builds are no install of their own.
    expect(forkChannelOfVersion("0.1.0-preview.20261201.1")).toBe("stable");
    expect(forkCliCommandNames("nightly")).toEqual(["zerobit-nightly", "zb-nightly"]);
    expect(forkCliCommandNames("stable")).toEqual(["zerobit", "zb"]);
  });

  it("sorts a nightly below the stable release of the same version", () => {
    expect(compareSemverVersions("0.1.0-nightly.20261201.1", "0.1.0")).toBeLessThan(0);
    expect(
      compareSemverVersions("0.1.0-nightly.20261201.2", "0.1.0-nightly.20261201.1"),
    ).toBeGreaterThan(0);
    expect(
      compareSemverVersions("0.1.0-nightly.20261202.1", "0.1.0-nightly.20261201.9"),
    ).toBeGreaterThan(0);
    expect(desktopUpdateChannelOf("0.1.0-nightly.20261201.1")).toBe("nightly");
    expect(desktopUpdateChannelOf("0.1.0")).toBe("latest");
    expect(updateFeedFileName("nightly", "darwin", "arm64")).toBe("nightly-mac.yml");
  });
});
