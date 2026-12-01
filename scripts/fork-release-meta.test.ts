// @effect-diagnostics nodeBuiltinImport:off - Drives the real shell script against a scratch Git repository.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

const script = NodePath.resolve(import.meta.dirname, "fork-release-meta.sh");

const TAGS = [
  "v0.0.9",
  "v0.1.0-nightly.20261130.1",
  "v0.1.0-nightly.20261201.1",
  "v0.1.0-nightly.20261201.2",
  "v0.1.0-nightly.20261201.10",
  "v0.1.0",
  "v0.1.1-nightly.20261202.1",
  // Neither channel's: never a previous tag.
  "v0.1.0-preview.20261201.1",
  "v0.1.0-beta.1",
];

let repo = "";

beforeAll(async () => {
  repo = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "fork-release-meta-"));
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", args, {
      cwd: repo,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.com",
        GIT_CONFIG_NOSYSTEM: "1",
        HOME: repo,
      },
    });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "base");
  for (const tag of TAGS) git("tag", tag);
});

afterAll(async () => {
  if (repo) await NodeFSP.rm(repo, { recursive: true, force: true });
});

function meta(tag: string) {
  const result = NodeChildProcess.spawnSync("bash", [script, tag], { cwd: repo, encoding: "utf8" });
  const fields = Object.fromEntries(
    result.stdout
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
  return { status: result.status, stderr: result.stderr, fields };
}

describe("fork-release-meta.sh", () => {
  it("builds a plain semver tag as the stable, latest release", () => {
    const { status, fields } = meta("v0.1.0");
    expect(status).toBe(0);
    expect(fields).toMatchObject({
      channel: "stable",
      version: "0.1.0",
      tag: "v0.1.0",
      previous_tag: "v0.0.9",
      release_name: "Zerobit Code v0.1.0",
      prerelease: "false",
      make_latest: "true",
      feed: "latest",
    });
    expect(fields.ref).toMatch(/^[0-9a-f]{40}$/);
  });

  it("builds a nightly tag as a Zerobit Code Nightly prerelease that is never latest", () => {
    const { status, fields } = meta("v0.1.0-nightly.20261201.2");
    expect(status).toBe(0);
    expect(fields).toMatchObject({
      channel: "nightly",
      version: "0.1.0-nightly.20261201.2",
      previous_tag: "v0.1.0-nightly.20261201.1",
      release_name: "Zerobit Code Nightly v0.1.0-nightly.20261201.2",
      prerelease: "true",
      make_latest: "false",
      feed: "nightly",
    });
  });

  it("finds the previous tag within the same channel, in numeric order", () => {
    expect(meta("v0.1.0-nightly.20261201.10").fields.previous_tag).toBe(
      "v0.1.0-nightly.20261201.2",
    );
    // A stable release in between is not a nightly's previous release.
    expect(meta("v0.1.1-nightly.20261202.1").fields.previous_tag).toBe(
      "v0.1.0-nightly.20261201.10",
    );
    expect(meta("v0.1.0-nightly.20261130.1").fields.previous_tag).toBe("");
    expect(meta("v0.0.9").fields.previous_tag).toBe("");
  });

  it.each([
    "0.1.0",
    "v0.1",
    "v0.1.0-nightly.2026121.1",
    "v0.1.0-nightly.20261201",
    "v0.1.0-preview.20261201.1",
    "v0.1.0-beta.1",
    "v0.1.0-nightly.20261201.1-h1db.1",
  ])("refuses %s", (tag) => {
    const { status, stderr } = meta(tag);
    expect(status).toBe(1);
    expect(stderr).toContain("release tags are");
  });

  it("refuses a well-formed tag that does not exist", () => {
    const { status, stderr } = meta("v9.9.9-nightly.20261201.1");
    expect(status).toBe(1);
    expect(stderr).toContain("does not exist");
  });
});
