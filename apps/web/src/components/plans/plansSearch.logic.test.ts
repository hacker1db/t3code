import type { PlanSummary } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  filterPlans,
  groupPlans,
  guessPlanProject,
  parsePlanQuery,
  planListPreferences,
  planSections,
  plansSearchFromUrl,
  sortPlans,
} from "./plansSearch.logic";

const plan = (overrides: Partial<PlanSummary> & Pick<PlanSummary, "id">): PlanSummary => ({
  title: overrides.id,
  status: "active",
  path: `/plans/${overrides.id}.md`,
  ...overrides,
});

const PLANS = [
  plan({ id: "a", title: "Plans page", stage: "planning", tags: ["t3"], updated: "2026-11-03" }),
  plan({
    id: "b",
    title: "Vim panes",
    stage: "in_progress",
    tags: ["t3", "vim"],
    updated: "2026-11-05",
    progress: { checked: 3, total: 4 },
  }),
  plan({
    id: "c",
    title: "Old idea",
    status: "archived",
    stage: "planning",
    updated: "2026-10-01",
  }),
  plan({
    id: "d",
    title: "Done thing",
    status: "completed",
    stage: "completed",
    progress: { checked: 2, total: 2 },
  }),
];

describe("parsePlanQuery", () => {
  it("splits qualifiers from free text", () => {
    expect(parsePlanQuery("status:All stage:in-progress tag:T3 tag:vim id:Y7 panes")).toEqual({
      text: "panes",
      status: "all",
      stage: "in_progress",
      tags: ["t3", "vim"],
      id: "Y7",
    });
  });
});

describe("filterPlans", () => {
  it("defaults to active plans and matches title, id and tags", () => {
    expect(filterPlans(PLANS, { planStatus: "active" }).map((p) => p.id)).toEqual(["a", "b"]);
    expect(filterPlans(PLANS, { planStatus: "active", q: "vim" }).map((p) => p.id)).toEqual(["b"]);
  });

  it("lets search qualifiers override the status menu", () => {
    expect(
      filterPlans(PLANS, { planStatus: "active", q: "status:archived" }).map((p) => p.id),
    ).toEqual(["c"]);
  });

  it("requires every chosen tag", () => {
    expect(
      filterPlans(PLANS, { planStatus: "all", planTag: ["t3", "vim"] }).map((p) => p.id),
    ).toEqual(["b"]);
  });

  it("filters by stage", () => {
    expect(
      filterPlans(PLANS, { planStatus: "all", planStage: "planning" }).map((p) => p.id),
    ).toEqual(["a", "c"]);
  });
});

describe("sortPlans and groupPlans", () => {
  it("sorts by progress, then most recently updated", () => {
    expect(sortPlans(PLANS, "progress").map((p) => p.id)).toEqual(["d", "b", "a", "c"]);
  });

  it("groups by status in lifecycle order with counts", () => {
    expect(groupPlans(PLANS, "status").map((group) => [group.label, group.plans.length])).toEqual([
      ["Active", 2],
      ["Completed", 1],
      ["Archived", 1],
    ]);
  });

  it("groups by stage in workflow order", () => {
    expect(groupPlans(PLANS, "stage").map((group) => group.key)).toEqual([
      "planning",
      "in_progress",
      "completed",
    ]);
  });
});

describe("URL search", () => {
  it("drops unknown values and keeps defaults implicit", () => {
    expect(
      plansSearchFromUrl({ planStatus: "bogus", planSort: "updated", planTag: "t3", plan: "abc" }),
    ).toEqual({ planStatus: "active", planTag: ["t3"], q: undefined, plan: "abc" });
    expect(planListPreferences({ planGroup: "stage", planSort: "title" })).toEqual({
      planStatus: "active",
      planSort: "title",
      planGroup: "stage",
    });
  });
});

describe("planSections", () => {
  it("lists headings outside code fences", () => {
    expect(planSections("# Title\n## Context\n```md\n## not a heading\n```\n### Steps\n")).toEqual([
      { level: 1, text: "Title" },
      { level: 2, text: "Context" },
      { level: 3, text: "Steps" },
    ]);
  });
});

describe("guessPlanProject", () => {
  const projects = [
    { title: "t3code", workspaceRoot: "/Users/me/Developer/osc/t3code/main" },
    { title: "plan-manager", workspaceRoot: "/Users/me/Developer/plan-manager/main" },
  ];

  it("prefers a project the plan names by title or workspace path", () => {
    expect(guessPlanProject("Context: repo plan-manager, worktree main", projects)?.title).toBe(
      "plan-manager",
    );
    expect(guessPlanProject("edit /Users/me/Developer/osc/t3code/main/apps", projects)?.title).toBe(
      "t3code",
    );
  });

  it("returns null when no project is named", () => {
    expect(guessPlanProject("A plan about gardening", projects)).toBeNull();
  });
});
