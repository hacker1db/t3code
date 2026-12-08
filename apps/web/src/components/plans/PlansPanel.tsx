import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { PlanSummary, ScopedThreadRef } from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowLeftIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderPlusIcon,
  ListChecks,
} from "lucide-react";
import { useState } from "react";

import { openUrlInPreview } from "~/browser/openFileInPreview";
import { readLocalApi } from "~/localApi";
import { useRightPanelStore } from "~/rightPanelStore";
import { planDetail, plansList, plansServe } from "~/state/plans";
import { previewEnvironment } from "~/state/preview";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { RefreshIcon } from "../ui/refresh-icon";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  filterPlans,
  isPlanStatusFilter,
  parentDirectory,
  pathForFileViewer,
  planDashboardUrl,
  PLAN_STATUS_FILTERS,
  type PlanStatusFilter,
} from "./plans.logic";
import { usePlansProject } from "./usePlansProject";

const STATUS_LABELS: Record<PlanStatusFilter, string> = {
  active: msg("Active", { $context: "plan status" }),
  completed: msg("Completed", { $context: "plan status" }),
  archived: msg("Archived", { $context: "plan status" }),
  all: msg("All", { $context: "plan status filter" }),
};

function PlanStatusBadge({ status }: { status: string }) {
  const variant = status === "active" ? "info" : status === "completed" ? "success" : "secondary";
  return (
    <Badge size="sm" variant={variant}>
      {status}
    </Badge>
  );
}

function PlansEmptyState(props: {
  title: string;
  description: string;
  onRetry?: () => void;
  refreshing?: boolean;
}) {
  return (
    <Empty className="scrollbar-gutter-both min-h-0 justify-center-safe overflow-y-auto [&>*]:shrink-0">
      <EmptyMedia variant="icon">
        <ListChecks />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>{props.title}</EmptyTitle>
        <EmptyDescription>{props.description}</EmptyDescription>
      </EmptyHeader>
      {props.onRetry ? (
        <Button size="sm" variant="outline" onClick={props.onRetry} disabled={props.refreshing}>
          <RefreshIcon size="sm" refreshing={props.refreshing ?? false} />
          <T>Retry</T>
        </Button>
      ) : null}
    </Empty>
  );
}

/** Reads the Plan Manager library through the environment's `plan` CLI; read-only by design. */
export function PlansPanel(props: {
  threadRef: ScopedThreadRef;
  planId: string | undefined;
  workspaceRoot: string | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { threadRef } = props;
  const environmentId = threadRef.environmentId;
  const list = useEnvironmentQuery(plansList({ environmentId, input: {} }));
  const [status, setStatus] = useState<PlanStatusFilter>("active");
  const [query, setQuery] = useState("");
  const planHome = list.data?.planHome ?? null;
  const { plansProject, addPlansProject } = usePlansProject(environmentId, planHome);
  const openPlan = (planId: string | null) =>
    useRightPanelStore.getState().openPlans(threadRef, planId);

  if (list.data === null) {
    if (list.error !== null) {
      return (
        <PlansEmptyState
          title={gt("Could not load plans")}
          description={list.error}
          onRetry={list.refresh}
          refreshing={list.isPending}
        />
      );
    }
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }

  if (!list.data.available) {
    return (
      <PlansEmptyState
        title={gt("Plan Manager not found")}
        description={gt(
          "Install the `plan` CLI on this environment's PATH to browse your plans here.",
        )}
        onRetry={list.refresh}
        refreshing={list.isPending}
      />
    );
  }

  const selected = props.planId
    ? (list.data.plans.find((plan) => plan.id === props.planId) ?? null)
    : null;
  if (props.planId) {
    return (
      <PlanDetailView
        threadRef={threadRef}
        planId={props.planId}
        summary={selected}
        workspaceRoot={props.workspaceRoot}
        onBack={() => openPlan(null)}
      />
    );
  }

  const visible = filterPlans(list.data.plans, status, query);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-col gap-2 border-b border-border/60 p-2">
        <Input
          type="search"
          size="sm"
          placeholder={gt("Search plans")}
          aria-label={gt("Search plans")}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        <div className="flex items-center justify-between gap-2">
          <ToggleGroup
            aria-label={gt("Plan status")}
            variant="segmented"
            value={[status]}
            onValueChange={(next) => {
              const value = next[0];
              if (isPlanStatusFilter(value)) setStatus(value);
            }}
          >
            {PLAN_STATUS_FILTERS.map((filter) => (
              <Toggle key={filter} value={filter}>
                {messages(STATUS_LABELS[filter])}
              </Toggle>
            ))}
          </ToggleGroup>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt("Refresh plans")}
            onClick={list.refresh}
            disabled={list.isPending}
          >
            <RefreshIcon size="sm" refreshing={list.isPending} />
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
        {visible.length === 0 ? (
          <p className="p-4 text-center text-xs text-muted-foreground">
            <T>No plans match.</T>
          </p>
        ) : (
          visible.map((plan) => (
            <PlanRow key={plan.id} plan={plan} onSelect={() => openPlan(plan.id)} />
          ))
        )}
      </div>
      <footer className="flex items-center justify-between gap-2 border-t border-border/60 px-2 py-1.5 text-2xs text-muted-foreground">
        <span>
          <T>
            <Var>{visible.length}</Var> of <Var>{list.data.plans.length}</Var> plans
          </T>
        </span>
        {planHome !== null && plansProject === null ? (
          <Button size="xs" variant="ghost" onClick={() => void addPlansProject()}>
            <FolderPlusIcon className="size-3.5" />
            <T>Add Plans as project</T>
          </Button>
        ) : null}
      </footer>
    </div>
  );
}

function PlanRow({ plan, onSelect }: { plan: PlanSummary; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className="flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none"
    >
      <span className="truncate text-sm">{plan.title}</span>
      <span className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
        <PlanStatusBadge status={plan.status} />
        {plan.updated ? (
          <span className="shrink-0">
            <RelativeTime timestamp={plan.updated} />
          </span>
        ) : null}
        <span className="truncate font-mono">{plan.id}</span>
      </span>
    </button>
  );
}

function PlanDetailView(props: {
  threadRef: ScopedThreadRef;
  planId: string;
  summary: PlanSummary | null;
  workspaceRoot: string | undefined;
  onBack: () => void;
}) {
  const gt = useGT();
  const { threadRef } = props;
  const environmentId = threadRef.environmentId;
  const detail = useEnvironmentQuery(planDetail({ environmentId, input: { id: props.planId } }));
  const serve = useAtomCommand(plansServe, { reportFailure: false });
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const [opening, setOpening] = useState(false);
  const plan = detail.data ?? props.summary;

  const openDashboard = async () => {
    setOpening(true);
    // Promise settlement in place of try/finally, which the React Compiler cannot compile.
    const settled = await settlePromise(async () => {
      const served = await serve({ environmentId, input: {} });
      if (served._tag === "Failure") {
        const error = squashAtomCommandFailure(served);
        toastManager.add({
          type: "error",
          title: gt("Could not start the Plan Manager dashboard"),
          description: error instanceof Error ? error.message : gt("An error occurred."),
        });
        return;
      }
      const url = planDashboardUrl(served.value.dashboardUrl, plan);
      const opened = await openUrlInPreview({ threadRef, url, openPreview });
      if (opened._tag === "Success") return;
      // Without the integrated browser, fall back to the system browser.
      await readLocalApi()?.shell.openExternal(url);
    });
    setOpening(false);
    if (settled._tag === "Failure") throw squashAtomCommandFailure(settled);
  };

  const openFile = () => {
    if (!plan) return;
    useRightPanelStore
      .getState()
      .openFile(threadRef, pathForFileViewer(plan.path, props.workspaceRoot));
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1 border-b border-border/60 p-1.5">
        <Button size="icon-xs" variant="ghost" aria-label={gt("All plans")} onClick={props.onBack}>
          <ArrowLeftIcon />
        </Button>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          {plan?.title ?? props.planId}
        </span>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => void openDashboard()}
          disabled={opening}
          aria-busy={opening}
        >
          <ExternalLinkIcon className="size-3.5" />
          <T>Open in Plan Manager dashboard</T>
        </Button>
        <Button size="xs" variant="ghost" onClick={openFile} disabled={!plan}>
          <FileTextIcon className="size-3.5" />
          <T>Open file</T>
        </Button>
      </div>
      {plan ? (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border/60 px-3 py-1.5 text-2xs text-muted-foreground">
          <PlanStatusBadge status={plan.status} />
          {plan.stage ? <span>{plan.stage}</span> : null}
          {plan.updated ? (
            <span>
              <T>
                Updated{" "}
                <Var>
                  <RelativeTime timestamp={plan.updated} />
                </Var>
              </T>
            </span>
          ) : null}
          <span className="font-mono">{plan.id}</span>
        </div>
      ) : null}
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
        {detail.data ? (
          <ChatMarkdown
            text={detail.data.body}
            cwd={parentDirectory(detail.data.path)}
            threadRef={threadRef}
            environmentId={environmentId}
            className="mx-auto max-w-4xl px-6 py-5"
          />
        ) : detail.error !== null ? (
          <PlansEmptyState
            title={gt("Could not load this plan")}
            description={detail.error}
            onRetry={detail.refresh}
            refreshing={detail.isPending}
          />
        ) : (
          <div className="flex h-full items-center justify-center">
            <Spinner />
          </div>
        )}
      </div>
    </div>
  );
}
