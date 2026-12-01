import type { ChangeRequest } from "@t3tools/contracts";

const STACK_SECTION_START = "<!-- t3code:stack:start -->";
const STACK_SECTION_END = "<!-- t3code:stack:end -->";

/** Deep enough for real stacks, shallow enough that a base-branch cycle cannot spin. */
export const MAX_STACK_LAYERS = 12;

export type PullRequestStackLayer = Pick<
  ChangeRequest,
  "number" | "title" | "url" | "headRefName" | "baseRefName" | "state"
>;

export interface PullRequestStackRebaseHint {
  readonly number: number;
  readonly headBranch: string;
  readonly newBaseBranch: string;
  /** The merged parent's last head commit, the upstream of a `git rebase --onto`. */
  readonly parentHeadSha: string | null;
}

export interface PullRequestStackSyncResult {
  /** Bottom to top. Empty when the branch has no open change request. */
  readonly layers: ReadonlyArray<PullRequestStackLayer>;
  readonly retargeted: ReadonlyArray<{
    readonly number: number;
    readonly fromBaseBranch: string;
    readonly toBaseBranch: string;
  }>;
  /** Layers retargeted past a squashed or rebased parent; they still carry its commits. */
  readonly rebaseNeeded: ReadonlyArray<PullRequestStackRebaseHint>;
  readonly updatedDescriptions: ReadonlyArray<number>;
  /** The remote the rebase hints' new bases live on. */
  readonly remoteName: string | null;
  /** How the open layers were linked on the host; absent when nothing was linked. */
  readonly nativeStack?: {
    readonly backend: "gh-stack" | "builtin";
    readonly stackNumber: number | null;
    readonly reason: string | null;
  };
}

export function renderStackSection(
  layers: ReadonlyArray<Pick<PullRequestStackLayer, "number">>,
  current: number,
): string {
  const lines = layers.map((layer, index) => {
    const marker = layer.number === current ? " 👈 this PR" : "";
    return `${index + 1}. #${layer.number}${marker}`;
  });
  return [
    STACK_SECTION_START,
    "**Stack**: merge in order. Each PR targets the branch of the one before it.",
    "",
    ...lines,
    STACK_SECTION_END,
  ].join("\n");
}

export function withStackSection(body: string | null, section: string): string {
  const current = body ?? "";
  const start = current.indexOf(STACK_SECTION_START);
  const end = current.indexOf(STACK_SECTION_END, start);
  if (start !== -1 && end !== -1) {
    return (
      current.slice(0, start) +
      section +
      current.slice(end + STACK_SECTION_END.length)
    ).trimEnd();
  }
  const trimmed = current.trimEnd();
  return trimmed.length === 0 ? section : `${trimmed}\n\n${section}`;
}

export function hasStackSection(body: string | null): boolean {
  return body?.includes(STACK_SECTION_START) === true;
}

// Git allows `;`, `$(` and backticks in branch names, and an agent runs this in a shell.
const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

export function rebaseCommand(hint: PullRequestStackRebaseHint, remoteName: string): string {
  const upstream = hint.parentHeadSha ?? "<merged parent's last commit>";
  return [
    "git",
    "rebase",
    "--onto",
    shellQuote(`${remoteName}/${hint.newBaseBranch}`),
    shellQuote(upstream),
    shellQuote(hint.headBranch),
  ].join(" ");
}
