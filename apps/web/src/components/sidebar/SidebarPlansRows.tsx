import { T, Var } from "gt-react";
import { ListChecks } from "lucide-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { plansList } from "../../state/plans";
import { useEnvironmentQuery } from "../../state/query";
import { filterPlans, PLANS_PROJECT_TITLE, samePath } from "../plans/plans.logic";
import { RelativeTime } from "../RelativeTime";

const SIDEBAR_PLAN_LIMIT = 6;

/** Cheap pre-check so only a likely Plans project asks its environment for the plan home. */
export function mayBePlansProject(group: SidebarProjectSnapshot): boolean {
  return group.title === PLANS_PROJECT_TITLE || /[\\/]plans[\\/]?$/i.test(group.workspaceRoot);
}

/** The newest active plans, listed under the project rooted at the Plan Manager library. */
export const SidebarPlansRows = memo(function SidebarPlansRows(props: {
  group: SidebarProjectSnapshot;
  onOpenPlan: (group: SidebarProjectSnapshot, planId: string | null) => void;
}) {
  const { group } = props;
  const list = useEnvironmentQuery(plansList({ environmentId: group.environmentId, input: {} }));
  const data = list.data;
  if (!data?.available || data.planHome === null || !samePath(group.workspaceRoot, data.planHome)) {
    return null;
  }
  const active = filterPlans(data.plans, "active", "");
  const rowClassName =
    "flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-(--control-radius) pl-(--sidebar-row-content-inset) pr-2 text-left text-sm text-sidebar-foreground/80 outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
  return (
    <>
      {active.slice(0, SIDEBAR_PLAN_LIMIT).map((plan) => (
        <li key={`plan:${plan.id}`} className="list-none">
          <button
            type="button"
            className={rowClassName}
            onClick={() => props.onOpenPlan(group, plan.id)}
          >
            <ListChecks aria-hidden className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{plan.title}</span>
            {plan.updated ? (
              <span className="shrink-0 text-xs text-sidebar-muted-foreground">
                <RelativeTime timestamp={plan.updated} />
              </span>
            ) : null}
          </button>
        </li>
      ))}
      <li className="list-none">
        <button
          type="button"
          className={cn(rowClassName, "text-sidebar-muted-foreground")}
          onClick={() => props.onOpenPlan(group, null)}
        >
          <span className="min-w-0 flex-1 truncate">
            <T>
              All plans (<Var>{active.length}</Var> active of <Var>{data.plans.length}</Var>)
            </T>
          </span>
        </button>
      </li>
    </>
  );
});
