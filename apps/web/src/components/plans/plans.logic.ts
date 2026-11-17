import type { PlanSummary } from "@t3tools/contracts";

export const PLAN_STATUS_FILTERS = ["active", "completed", "archived", "all"] as const;
export type PlanStatusFilter = (typeof PLAN_STATUS_FILTERS)[number];

export const PLANS_PROJECT_TITLE = "Plans";

export function isPlanStatusFilter(value: unknown): value is PlanStatusFilter {
  return PLAN_STATUS_FILTERS.some((filter) => filter === value);
}

export function filterPlans(
  plans: ReadonlyArray<PlanSummary>,
  status: PlanStatusFilter,
  query: string,
): ReadonlyArray<PlanSummary> {
  const needle = query.trim().toLowerCase();
  return plans
    .filter((plan) => status === "all" || plan.status === status)
    .filter(
      (plan) =>
        needle.length === 0 ||
        plan.title.toLowerCase().includes(needle) ||
        plan.id.toLowerCase().includes(needle) ||
        (plan.tags ?? []).some((tag) => tag.toLowerCase().includes(needle)),
    )
    .toSorted((left, right) => (right.updated ?? "").localeCompare(left.updated ?? ""));
}

const trimTrailingSeparators = (path: string) => path.replace(/[\\/]+$/, "");

export function samePath(left: string, right: string): boolean {
  return trimTrailingSeparators(left) === trimTrailingSeparators(right);
}

/** The path relative to `root` when it sits inside it, else the path unchanged. */
export function pathForFileViewer(path: string, root: string | undefined): string {
  if (!root) return path;
  const base = trimTrailingSeparators(root);
  return path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path;
}

export function parentDirectory(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index > 0 ? path.slice(0, index) : path;
}

/** The dashboard page for a plan, from the CLI's own per-plan URL when it is on that dashboard. */
export function planDashboardUrl(dashboardUrl: string, plan: PlanSummary | null): string {
  if (plan?.url && plan.url.startsWith(trimTrailingSeparators(dashboardUrl))) return plan.url;
  return dashboardUrl;
}
