import type { PlanSummary } from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import {
  ArrowDownUpIcon,
  CalendarArrowDownIcon,
  CircleCheckIcon,
  CircleDotIcon,
  ClockIcon,
  FilterIcon,
  LayersIcon,
  ListChecks,
  ListTodoIcon,
  RowsIcon,
  TypeIcon,
  WorkflowIcon,
  ArchiveIcon,
} from "lucide-react";
import { memo } from "react";

import { PullRequestCompactFilterMenu } from "~/components/pullRequest/PullRequestCompactFilterMenu";
import {
  PullRequestSearchInput,
  type PullRequestFilterOption,
} from "~/components/pullRequest/PullRequestListFilters";
import { PullRequestListGhost } from "~/components/pullRequest/PullRequestGhosts";
import { resolveFilterOptions } from "~/components/pullRequest/pullRequestListOptions";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "~/components/WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { plansList } from "~/state/plans";
import { useEnvironmentQuery } from "~/state/query";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { RefreshIcon } from "../ui/refresh-icon";
import { SidebarInset } from "../ui/sidebar";
import { PlanDetailPane } from "./PlanDetailPane";
import { PlanProgressMeter, PlanStageChip, PlanStatusChip, PlanTagChip } from "./PlanChips";
import { PlanSavedViewsMenu } from "./PlanSavedViewsMenu";
import {
  filterPlans,
  groupPlans,
  PLAN_STAGE_ORDER,
  planListPreferences,
  planTagCounts,
  sortPlans,
  stageLabel,
  writePlanListPreferences,
  type PlanGroupValue,
  type PlanListPreferences,
  type PlanSortValue,
  type PlanStatusValue,
  type PlansSearch,
} from "./plansSearch.logic";
import { PRODUCT_NAME } from "@t3tools/brand";

const SORT_OPTIONS = [
  { value: "updated", label: msg("Recently updated"), Icon: ClockIcon },
  { value: "created", label: msg("Newest"), Icon: CalendarArrowDownIcon },
  { value: "title", label: msg("Title", { $context: "sort plans by title" }), Icon: TypeIcon },
  { value: "progress", label: msg("Most progress"), Icon: ListTodoIcon },
] as const satisfies ReadonlyArray<PullRequestFilterOption<PlanSortValue>>;

const GROUP_OPTIONS = [
  { value: "status", label: msg("Group by status"), Icon: CircleDotIcon },
  { value: "stage", label: msg("Group by stage"), Icon: WorkflowIcon },
  { value: "none", label: msg("No grouping"), Icon: RowsIcon },
] as const satisfies ReadonlyArray<PullRequestFilterOption<PlanGroupValue>>;

const STATUS_OPTIONS = [
  { value: "active", label: msg("Active", { $context: "plan status" }), Icon: CircleDotIcon },
  {
    value: "completed",
    label: msg("Completed", { $context: "plan status" }),
    Icon: CircleCheckIcon,
  },
  { value: "archived", label: msg("Archived", { $context: "plan status" }), Icon: ArchiveIcon },
  { value: "all", label: msg("All", { $context: "plan status filter" }), Icon: LayersIcon },
] as const satisfies ReadonlyArray<PullRequestFilterOption<PlanStatusValue>>;

/** The Plan Manager library as a full page: search, filter, group, and open one beside it. */
export function PlansPage() {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate({ from: "/plans" });
  const search = useSearch({ from: "/_chat/plans" });
  const environmentId = usePrimaryEnvironmentId();
  const list = useEnvironmentQuery(
    environmentId === null ? null : plansList({ environmentId, input: {} }),
  );
  const plans = list.data?.plans ?? [];
  const preferences = planListPreferences(search);
  const sort = preferences.planSort ?? "updated";
  const group = preferences.planGroup ?? "status";
  const visible = sortPlans(filterPlans(plans, preferences), sort);
  const groups = groupPlans(visible, group, messages);
  const tags = planTagCounts(plans);
  const selected = search.plan ? (plans.find((plan) => plan.id === search.plan) ?? null) : null;

  const navigateTo = (next: PlansSearch) => {
    writePlanListPreferences(planListPreferences(next));
    void navigate({ search: { ...next, q: next.q } });
  };
  const updatePreferences = (patch: Partial<PlanListPreferences>) =>
    navigateTo({
      ...planListPreferences({ ...preferences, ...patch }),
      ...(search.plan ? { plan: search.plan } : {}),
    });
  const selectPlan = (planId: string | null) =>
    navigateTo({ ...preferences, ...(planId ? { plan: planId } : {}) });

  const filterCount =
    (preferences.planStatus === "active" ? 0 : 1) +
    (preferences.planStage ? 1 : 0) +
    (preferences.planTag?.length ?? 0);

  const body =
    environmentId === null ? (
      <PlansEmpty
        title={gt("No environment")}
        description={gt("Connect to a {productName} server to see plans.", {
          productName: PRODUCT_NAME,
        })}
      />
    ) : list.data === null && list.error === null ? (
      <PullRequestListGhost />
    ) : list.data === null ? (
      <PlansEmpty
        title={gt("Could not load plans")}
        description={list.error ?? ""}
        onRetry={list.refresh}
      />
    ) : !list.data.available ? (
      <PlansEmpty
        title={gt("Plan Manager not found")}
        description={gt(
          "Install the `plan` CLI on this environment's PATH to browse your plans here.",
        )}
        onRetry={list.refresh}
      />
    ) : groups.length === 0 ? (
      <PlansEmpty
        title={gt("No plans match")}
        description={
          plans.length === 0
            ? gt("The plan library is empty.")
            : gt("Change the search or filters, or try qualifiers like status:all or tag:name.")
        }
      />
    ) : (
      <div className="flex flex-col gap-6">
        {list.error ? (
          <p className="rounded-lg border border-warning/30 bg-warning-surface px-3 py-2 text-xs">
            <T>
              <Var>{list.error}</Var> Showing the plans that loaded.
            </T>
          </p>
        ) : null}
        {groups.map((planGroup) => (
          <section
            key={planGroup.key}
            className="flex flex-col gap-0.5"
            aria-label={planGroup.label}
          >
            <h2 className="flex items-center gap-1.5 px-3 pb-1 text-xs font-medium text-muted-foreground">
              {planGroup.label}
              <span className="font-normal tabular-nums">· {planGroup.plans.length}</span>
            </h2>
            {planGroup.plans.map((plan) => (
              <PlanListRow
                key={plan.id}
                plan={plan}
                selected={plan.id === search.plan}
                showStatus={group !== "status"}
                onSelect={selectPlan}
              />
            ))}
          </section>
        ))}
      </div>
    );

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="@container/plans relative flex min-h-0 flex-1">
        <div
          {...workspaceAreaProps("plans", 1, gt("Plans"))}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background"
        >
          <WorkspacePageHeader electron={isElectron} className="relative bg-background">
            <WorkspaceBreadcrumb ariaLabel={gt("Plans breadcrumb")}>
              <WorkspaceBreadcrumbItem current>
                <h1 className="truncate">
                  <T>Plans</T>
                </h1>
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>
            <div className="min-w-0 flex-1" />
            {list.data?.planHome ? (
              <span className="truncate font-mono text-2xs text-muted-foreground">
                {list.data.planHome}
              </span>
            ) : null}
          </WorkspacePageHeader>
          <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
            <WorkspacePageContainer width="expanded" className="min-h-full gap-4">
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-48 flex-1">
                  <PullRequestSearchInput
                    value={search.q ?? ""}
                    label={gt("Search plans")}
                    placeholder={gt("Search plans  (status:active stage:planning tag:t3)")}
                    onChange={(q) => updatePreferences({ q: q || undefined })}
                    onSubmit={(q) => updatePreferences({ q: q || undefined })}
                  />
                </div>
                <PullRequestCompactFilterMenu
                  label={gt("Sort plans")}
                  triggerIcon={<ArrowDownUpIcon aria-hidden className="size-4" />}
                  triggerLabel={gt("Sort")}
                  outlined
                  value={sort}
                  options={resolveFilterOptions(SORT_OPTIONS, messages)}
                  onChange={(next) =>
                    updatePreferences({ planSort: next === "updated" ? undefined : next })
                  }
                />
                <Menu>
                  <MenuTrigger
                    render={<Button variant="outline" />}
                    aria-label={gt("Filter plans")}
                  >
                    <FilterIcon aria-hidden className="size-4" />
                    <T>Filters</T>
                    {filterCount > 0 ? (
                      <span className="tabular-nums text-muted-foreground">{filterCount}</span>
                    ) : null}
                  </MenuTrigger>
                  <MenuPopup align="start" className="max-h-[min(32rem,70vh)]">
                    <MenuGroup>
                      <MenuGroupLabel>
                        <T>Status</T>
                      </MenuGroupLabel>
                      <MenuRadioGroup
                        value={preferences.planStatus}
                        onValueChange={(next) =>
                          updatePreferences({ planStatus: next as PlanStatusValue })
                        }
                      >
                        {STATUS_OPTIONS.map((option) => (
                          <MenuRadioItem key={option.value} value={option.value}>
                            {messages(option.label)}
                          </MenuRadioItem>
                        ))}
                      </MenuRadioGroup>
                    </MenuGroup>
                    <MenuSeparator />
                    <MenuGroup>
                      <MenuGroupLabel>
                        <T>Stage</T>
                      </MenuGroupLabel>
                      <MenuRadioGroup
                        value={preferences.planStage ?? ""}
                        onValueChange={(next) =>
                          updatePreferences({ planStage: (next as string) || undefined })
                        }
                      >
                        <MenuRadioItem value="">
                          <T>Any stage</T>
                        </MenuRadioItem>
                        {PLAN_STAGE_ORDER.map((stage) => (
                          <MenuRadioItem key={stage} value={stage}>
                            {stageLabel(stage, messages)}
                          </MenuRadioItem>
                        ))}
                      </MenuRadioGroup>
                    </MenuGroup>
                    {tags.length > 0 ? (
                      <>
                        <MenuSeparator />
                        <MenuGroup>
                          <MenuGroupLabel>
                            <T>Tags</T>
                          </MenuGroupLabel>
                          {tags.map(({ tag, count }) => (
                            <MenuCheckboxItem
                              key={tag}
                              checked={preferences.planTag?.includes(tag) ?? false}
                              onCheckedChange={(checked) => {
                                const current = preferences.planTag ?? [];
                                updatePreferences({
                                  planTag: checked
                                    ? [...current, tag]
                                    : current.filter((value) => value !== tag),
                                });
                              }}
                            >
                              <span className="min-w-0 flex-1 truncate">#{tag}</span>
                              <span className="tabular-nums text-muted-foreground">{count}</span>
                            </MenuCheckboxItem>
                          ))}
                        </MenuGroup>
                      </>
                    ) : null}
                  </MenuPopup>
                </Menu>
                <PullRequestCompactFilterMenu
                  label={gt("Group plans")}
                  outlined
                  iconOnly
                  value={group}
                  options={resolveFilterOptions(GROUP_OPTIONS, messages)}
                  onChange={(next) =>
                    updatePreferences({ planGroup: next === "status" ? undefined : next })
                  }
                />
                <PlanSavedViewsMenu
                  preferences={preferences}
                  onApply={(next) =>
                    navigateTo({ ...next, ...(search.plan ? { plan: search.plan } : {}) })
                  }
                />
                <Button
                  size="icon"
                  variant="outline"
                  aria-label={gt("Refresh plans")}
                  onClick={list.refresh}
                  disabled={list.isPending}
                >
                  <RefreshIcon size="md" refreshing={list.isPending} />
                </Button>
              </div>
              {list.data?.available ? (
                <p className="-mt-2 text-xs text-muted-foreground tabular-nums">
                  <T>
                    <Var>{visible.length}</Var> of <Var>{plans.length}</Var> plans
                  </T>
                </p>
              ) : null}
              {body}
            </WorkspacePageContainer>
          </div>
        </div>
        {search.plan && environmentId !== null ? (
          <PlanDetailPane
            key={search.plan}
            environmentId={environmentId}
            planId={search.plan}
            summary={selected}
            onClose={() => selectPlan(null)}
            onChanged={list.refresh}
          />
        ) : null}
      </div>
    </SidebarInset>
  );
}

function PlansEmpty(props: { title: string; description: string; onRetry?: () => void }) {
  return (
    <Empty>
      <EmptyMedia variant="icon">
        <ListChecks />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>{props.title}</EmptyTitle>
        <EmptyDescription>{props.description}</EmptyDescription>
      </EmptyHeader>
      {props.onRetry ? (
        <Button size="sm" variant="outline" onClick={props.onRetry}>
          <T>Retry</T>
        </Button>
      ) : null}
    </Empty>
  );
}

const PlanListRow = memo(function PlanListRow({
  plan,
  selected,
  showStatus,
  onSelect,
}: {
  plan: PlanSummary;
  selected: boolean;
  showStatus: boolean;
  onSelect: (planId: string) => void;
}) {
  return (
    <button
      type="button"
      aria-current={selected ? "true" : undefined}
      onClick={() => onSelect(plan.id)}
      className={cn(
        "flex w-full min-w-0 flex-col gap-1 rounded-md px-3 py-2 text-left [content-visibility:auto] [contain-intrinsic-block-size:52px]",
        selected ? "bg-accent" : "hover:bg-accent/60",
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm">{plan.title}</span>
        <PlanProgressMeter progress={plan.progress} />
        {plan.updated ? (
          <span className="shrink-0 text-2xs text-muted-foreground">
            <RelativeTime timestamp={plan.updated} />
          </span>
        ) : null}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
        {showStatus ? <PlanStatusChip status={plan.status} /> : null}
        <PlanStageChip stage={plan.stage} />
        <span className="shrink-0 font-mono">{plan.id}</span>
        {(plan.tags ?? []).slice(0, 4).map((tag) => (
          <PlanTagChip key={tag} tag={tag} />
        ))}
      </span>
    </button>
  );
});
