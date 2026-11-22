import type { PlanSummary } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

const PLAN_STATUS_VALUES = ["active", "completed", "archived", "all"] as const;
export type PlanStatusValue = (typeof PLAN_STATUS_VALUES)[number];
const PLAN_SORT_VALUES = ["updated", "created", "title", "progress"] as const;
export type PlanSortValue = (typeof PLAN_SORT_VALUES)[number];
const PLAN_GROUP_VALUES = ["status", "stage", "none"] as const;
export type PlanGroupValue = (typeof PLAN_GROUP_VALUES)[number];

/** Plan Manager's tracking stages, in workflow order. */
export const PLAN_STAGE_ORDER = [
  "planning",
  "awaiting_plan_review",
  "in_progress",
  "awaiting_pr_review",
  "completed",
] as const;

/**
 * List controls the Plans page remembers. Keys carry a `plan` prefix: the router merges every
 * route's search into one type, and the issue and pull-request pages already use `status`,
 * `sort` and `label` with other values. `q` matches theirs (a string).
 */
export interface PlanListPreferences {
  readonly planStatus: PlanStatusValue;
  readonly planStage?: string | undefined;
  readonly planTag?: ReadonlyArray<string> | undefined;
  readonly planSort?: Exclude<PlanSortValue, "updated"> | undefined;
  readonly planGroup?: Exclude<PlanGroupValue, "status"> | undefined;
  readonly q?: string | undefined;
}

export interface PlansSearch extends PlanListPreferences {
  /** The plan open beside the list. */
  readonly plan?: string;
}

const bounded = (value: unknown, max = 200): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
const oneOf = <T extends string>(values: ReadonlyArray<T>, value: unknown): T | undefined =>
  values.find((candidate) => candidate === value);

function tagList(raw: unknown): ReadonlyArray<string> | undefined {
  const tags = (Array.isArray(raw) ? raw : [raw]).flatMap((tag) => bounded(tag) ?? []);
  return tags.length === 0 ? undefined : [...new Set(tags)].slice(0, 20);
}

/** Normalizes list controls, so the URL, storage and saved views all hold the same shape. */
export function planListPreferences(raw: {
  readonly planStatus?: unknown;
  readonly planStage?: unknown;
  readonly planTag?: unknown;
  readonly planSort?: unknown;
  readonly planGroup?: unknown;
  readonly q?: unknown;
}): PlanListPreferences {
  const sort = oneOf(PLAN_SORT_VALUES, raw.planSort);
  const group = oneOf(PLAN_GROUP_VALUES, raw.planGroup);
  const stage = bounded(raw.planStage);
  const tags = tagList(raw.planTag);
  const q = bounded(raw.q);
  return {
    planStatus: oneOf(PLAN_STATUS_VALUES, raw.planStatus) ?? "active",
    ...(stage ? { planStage: stage } : {}),
    ...(tags ? { planTag: tags } : {}),
    ...(sort && sort !== "updated" ? { planSort: sort } : {}),
    ...(group && group !== "status" ? { planGroup: group } : {}),
    ...(q ? { q } : {}),
  };
}

export const plansSearchFromUrl = (raw: Record<string, unknown>): PlansSearch => {
  const preferences = planListPreferences(raw);
  const plan = bounded(raw.plan, 256);
  return {
    ...preferences,
    // `q` is always an own key: the router lays it over the parent route's unvalidated search.
    q: preferences.q,
    ...(plan ? { plan } : {}),
  };
};

const PREFERENCES_KEY = "t3.plans.preferences";
const PreferencesSchema = Schema.Struct({
  planStatus: Schema.optional(Schema.String),
  planStage: Schema.optional(Schema.String),
  planTag: Schema.optional(Schema.Array(Schema.String)),
  planSort: Schema.optional(Schema.String),
  planGroup: Schema.optional(Schema.String),
  q: Schema.optional(Schema.String),
});
const decodePreferences = Schema.decodeUnknownOption(PreferencesSchema);

export function readPlanListPreferences(): PlanListPreferences {
  try {
    const raw = typeof window === "undefined" ? null : window.localStorage.getItem(PREFERENCES_KEY);
    const decoded = raw ? decodePreferences(JSON.parse(raw)) : undefined;
    return planListPreferences(decoded?._tag === "Some" ? decoded.value : {});
  } catch {
    return planListPreferences({});
  }
}

export function writePlanListPreferences(preferences: PlanListPreferences): void {
  try {
    window.localStorage.setItem(PREFERENCES_KEY, JSON.stringify(planListPreferences(preferences)));
  } catch {
    // Storage can be full or forbidden; the page still works with defaults.
  }
}

export const PlanSavedView = Schema.Struct({
  id: Schema.String,
  name: Schema.String.check(Schema.isMaxLength(80)),
  preferences: PreferencesSchema,
});
export type PlanSavedView = typeof PlanSavedView.Type;
export const PlanSavedViews = Schema.Array(PlanSavedView);
export const PLAN_SAVED_VIEWS_KEY = "t3.plans.savedViews";
export const EMPTY_PLAN_SAVED_VIEWS: ReadonlyArray<PlanSavedView> = [];

export function sameListPreferences(
  left: PlanListPreferences,
  right: PlanListPreferences,
): boolean {
  return JSON.stringify(planListPreferences(left)) === JSON.stringify(planListPreferences(right));
}

export interface ParsedPlanQuery {
  readonly text: string;
  readonly status?: string;
  readonly stage?: string;
  readonly tags: ReadonlyArray<string>;
  readonly id?: string;
}

const QUALIFIER = /^(status|stage|tag|id):(.+)$/i;

/** Splits `status:active stage:planning tag:x id:abc free text` into qualifiers and text. */
export function parsePlanQuery(query: string): ParsedPlanQuery {
  const words: Array<string> = [];
  const tags: Array<string> = [];
  let status: string | undefined;
  let stage: string | undefined;
  let id: string | undefined;
  for (const token of query.trim().split(/\s+/).filter(Boolean)) {
    const match = QUALIFIER.exec(token);
    const key = match?.[1]?.toLowerCase();
    const value = match?.[2]?.replace(/^"|"$/g, "") ?? "";
    if (key === "status") status = value.toLowerCase();
    else if (key === "stage") stage = value.toLowerCase().replace(/-/g, "_");
    else if (key === "tag") tags.push(value.toLowerCase());
    else if (key === "id") id = value;
    else words.push(token);
  }
  return {
    text: words.join(" ").toLowerCase(),
    tags,
    ...(status === undefined ? {} : { status }),
    ...(stage === undefined ? {} : { stage }),
    ...(id === undefined ? {} : { id }),
  };
}

/** Qualifiers in the search box win over the menus they overlap. */
export function filterPlans(
  plans: ReadonlyArray<PlanSummary>,
  preferences: PlanListPreferences,
): ReadonlyArray<PlanSummary> {
  const query = parsePlanQuery(preferences.q ?? "");
  const status = query.status ?? preferences.planStatus;
  const stage = query.stage ?? preferences.planStage;
  const tags = [...(preferences.planTag ?? []).map((tag) => tag.toLowerCase()), ...query.tags];
  return plans.filter((plan) => {
    if (status !== "all" && plan.status !== status) return false;
    if (stage !== undefined && (plan.stage ?? "") !== stage) return false;
    const planTags = (plan.tags ?? []).map((tag) => tag.toLowerCase());
    if (!tags.every((tag) => planTags.includes(tag))) return false;
    if (query.id !== undefined && !plan.id.startsWith(query.id)) return false;
    if (query.text.length === 0) return true;
    return (
      plan.title.toLowerCase().includes(query.text) ||
      plan.id.toLowerCase().includes(query.text) ||
      planTags.some((tag) => tag.includes(query.text))
    );
  });
}

function progressRatio(plan: PlanSummary): number {
  const progress = plan.progress;
  return progress && progress.total > 0 ? progress.checked / progress.total : -1;
}

export function sortPlans(
  plans: ReadonlyArray<PlanSummary>,
  sort: PlanSortValue,
): ReadonlyArray<PlanSummary> {
  const byUpdated = (left: PlanSummary, right: PlanSummary) =>
    (right.updated ?? "").localeCompare(left.updated ?? "");
  return plans.toSorted((left, right) => {
    if (sort === "created") return (right.created ?? "").localeCompare(left.created ?? "");
    if (sort === "title") return left.title.localeCompare(right.title);
    if (sort === "progress") {
      return progressRatio(right) - progressRatio(left) || byUpdated(left, right);
    }
    return byUpdated(left, right);
  });
}

export function stageLabel(stage: string | null | undefined, resolve: MessageResolver = m): string {
  if (!stage) return resolve(msg("No stage"));
  const text = stage.replace(/_/g, " ");
  return text.slice(0, 1).toUpperCase() + text.slice(1);
}

const STATUS_ORDER = ["active", "completed", "archived"];
const STATUS_LABELS: Record<string, string> = {
  active: msg("Active", { $context: "plan status" }),
  completed: msg("Completed", { $context: "plan status" }),
  archived: msg("Archived", { $context: "plan status" }),
};

export function statusLabel(status: string, resolve: MessageResolver = m): string {
  const label = STATUS_LABELS[status];
  return label === undefined ? stageLabel(status, resolve) : resolve(label);
}

export interface PlanGroup {
  readonly key: string;
  readonly label: string;
  readonly plans: ReadonlyArray<PlanSummary>;
}

export function groupPlans(
  plans: ReadonlyArray<PlanSummary>,
  group: PlanGroupValue,
  resolve: MessageResolver = m,
): ReadonlyArray<PlanGroup> {
  if (group === "none") {
    return plans.length === 0 ? [] : [{ key: "all", label: resolve(msg("Plans")), plans }];
  }
  const order: ReadonlyArray<string> = group === "status" ? STATUS_ORDER : PLAN_STAGE_ORDER;
  const buckets = new Map<string, Array<PlanSummary>>();
  for (const plan of plans) {
    const key = (group === "status" ? plan.status : plan.stage) ?? "";
    const bucket = buckets.get(key) ?? [];
    bucket.push(plan);
    buckets.set(key, bucket);
  }
  const rank = (key: string) => {
    const index = order.indexOf(key);
    return index === -1 ? order.length : index;
  };
  return [...buckets.entries()]
    .toSorted(([left], [right]) => rank(left) - rank(right) || left.localeCompare(right))
    .map(([key, bucket]) => ({
      key: key || "none",
      label: group === "status" ? statusLabel(key, resolve) : stageLabel(key, resolve),
      plans: bucket,
    }));
}

/** Every tag in the library, most used first. */
export function planTagCounts(
  plans: ReadonlyArray<PlanSummary>,
): ReadonlyArray<{ readonly tag: string; readonly count: number }> {
  const counts = new Map<string, number>();
  for (const plan of plans) {
    for (const tag of plan.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .toSorted((left, right) => right.count - left.count || left.tag.localeCompare(right.tag));
}

export interface PlanSection {
  readonly level: number;
  readonly text: string;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,3})\s+(.+?)\s*#*\s*$/;

/** H1–H3 headings outside code fences, in order; the n-th matches the n-th rendered heading. */
export function planSections(markdown: string): ReadonlyArray<PlanSection> {
  const sections: Array<PlanSection> = [];
  let fence: string | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? "";
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const heading = HEADING.exec(line);
    if (heading?.[1] && heading[2]) {
      sections.push({ level: heading[1].length, text: heading[2].replace(/[*_`]/g, "") });
    }
  }
  return sections;
}

export interface PlanProjectCandidate {
  readonly title: string;
  readonly workspaceRoot: string;
}

const lastSegment = (path: string) =>
  path
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() ?? "";
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The project a plan most likely belongs to: the one whose workspace path, folder name, or title
 * the plan names (plans usually say the repo or worktree in Context). Longer matches win.
 */
export function guessPlanProject<T extends PlanProjectCandidate>(
  text: string,
  projects: ReadonlyArray<T>,
): T | null {
  const haystack = text.toLowerCase();
  let best: { project: T; score: number } | null = null;
  for (const project of projects) {
    const root = project.workspaceRoot.toLowerCase().replace(/[\\/]+$/, "");
    const names = [lastSegment(root), project.title.toLowerCase()].filter(
      (name) => name.length >= 3,
    );
    let score = root.length > 1 && haystack.includes(root) ? 1000 + root.length : 0;
    for (const name of names) {
      if (new RegExp(`(^|[^a-z0-9])${escapeRegExp(name)}([^a-z0-9]|$)`).test(haystack)) {
        score = Math.max(score, name.length);
      }
    }
    if (score > 0 && (best === null || score > best.score)) best = { project, score };
  }
  return best?.project ?? null;
}

/** The composer text for a thread about a plan. */
export function planThreadPrompt(plan: Pick<PlanSummary, "id" | "title" | "path">): string {
  return [
    `Let's work on the plan "${plan.title}" (Plan Manager id \`${plan.id}\`).`,
    `Read it first with \`plan show ${plan.id}\` (file: ${plan.path}), then follow its Context and next steps.`,
    "",
  ].join("\n");
}
