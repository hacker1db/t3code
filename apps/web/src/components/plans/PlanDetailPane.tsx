import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemWriteScope,
  AuthTerminalOperateScope,
  type EnvironmentId,
  type PlanLifecycleAction,
  type PlanSettableStage,
  type PlanSummary,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  ArchiveIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  CircleDotIcon,
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
  MessageSquarePlusIcon,
  RotateCcwIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { useOpenInPreferredEditor } from "~/editorPreferences";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { readLocalApi } from "~/localApi";
import { useProjects } from "~/state/entities";
import { m } from "~/i18n/messages";
import { useEnvironment } from "~/state/environments";
import { planDetail, plansServe, plansUpdateLifecycle } from "~/state/plans";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { RelativeTime } from "../RelativeTime";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { RefreshIcon } from "../ui/refresh-icon";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { parentDirectory, planDashboardUrl } from "./plans.logic";
import { PlanProgressMeter, PlanStageChip, PlanStatusChip, PlanTagChip } from "./PlanChips";
import { guessPlanProject, planSections, planThreadPrompt, stageLabel } from "./plansSearch.logic";

const SETTABLE_STAGES: ReadonlyArray<PlanSettableStage> = [
  "planning",
  "awaiting_plan_review",
  "in_progress",
  "awaiting_pr_review",
];

const failureMessage = (error: unknown) =>
  error instanceof Error ? error.message : m(msg("An error occurred."));

/** One plan beside the Plans page list, with Plan Manager's lifecycle actions. */
export function PlanDetailPane(props: {
  environmentId: EnvironmentId;
  planId: string;
  summary: PlanSummary | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, planId } = props;
  const detail = useEnvironmentQuery(planDetail({ environmentId, input: { id: planId } }));
  const plan = detail.data ?? props.summary;
  const environment = useEnvironment(environmentId);
  const availableEditors = environment?.serverConfig?.availableEditors ?? [];
  const openInEditor = useOpenInPreferredEditor(environmentId, availableEditors);
  const canWrite = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const canServe = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const serve = useAtomCommand(plansServe, { reportFailure: false });
  const updateLifecycle = useAtomCommand(plansUpdateLifecycle, { reportFailure: false });
  const newThread = useNewThreadHandler();
  const projects = useProjects();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt("Plan id copied"), timeout: 1500 }),
  });

  const sections = detail.data ? planSections(detail.data.body) : [];
  const liveProjects = projects.filter(
    (project) => project.archivedAt == null && project.environmentId === environmentId,
  );
  const suggested = plan
    ? guessPlanProject(`${plan.title}\n${detail.data?.body ?? ""}`, liveProjects)
    : null;
  const otherProjects = liveProjects.filter((project) => project !== suggested);

  const refreshAll = () => {
    detail.refresh();
    props.onChanged();
  };

  const runLifecycle = async (action: PlanLifecycleAction, label: string) => {
    const revision = detail.data?.revision;
    if (!revision) {
      toastManager.add({
        type: "error",
        title: gt("Cannot change this plan yet"),
        description: gt("Its revision has not loaded. Refresh and try again."),
      });
      return;
    }
    setBusy(label);
    // Promise settlement in place of try/finally, which the React Compiler cannot compile.
    const settled = await settlePromise(async () => {
      const result = await updateLifecycle({
        environmentId,
        input: { id: planId, expectedRevision: revision, action },
      });
      if (result._tag === "Success") {
        toastManager.add({ type: "success", title: label, timeout: 2500 });
        refreshAll();
        return;
      }
      const error = squashAtomCommandFailure(result);
      const conflict =
        typeof error === "object" &&
        error !== null &&
        "_tag" in error &&
        error._tag === "PlansRevisionConflictError";
      toastManager.add({
        type: conflict ? "warning" : "error",
        title: conflict
          ? gt("This plan changed since it loaded")
          : gt("Could not {action}", { action: label.toLowerCase() }),
        description: conflict
          ? gt("Nothing was written. The latest version has been loaded; review it and try again.")
          : failureMessage(error),
      });
      if (conflict) refreshAll();
    });
    setBusy(null);
    if (settled._tag === "Failure") throw squashAtomCommandFailure(settled);
  };

  const openDashboard = async () => {
    setBusy("dashboard");
    const settled = await settlePromise(async () => {
      const served = await serve({ environmentId, input: {} });
      if (served._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: gt("Could not start the Plan Manager dashboard"),
          description: failureMessage(squashAtomCommandFailure(served)),
        });
        return;
      }
      const url = planDashboardUrl(served.value.dashboardUrl, plan);
      const localApi = readLocalApi();
      if (localApi) await localApi.shell.openExternal(url);
      else window.open(url, "_blank", "noopener,noreferrer");
    });
    setBusy(null);
    if (settled._tag === "Failure") throw squashAtomCommandFailure(settled);
  };

  const openFile = async () => {
    if (!plan) return;
    const result = await openInEditor(plan.path);
    if (result._tag === "Success") return;
    toastManager.add({
      type: "error",
      title: gt("Could not open the plan file"),
      description: failureMessage(squashAtomCommandFailure(result)),
    });
  };

  const startThread = async (project: (typeof liveProjects)[number]) => {
    if (!plan) return;
    await newThread(scopeProjectRef(project.environmentId, project.id), {
      prompt: planThreadPrompt(plan),
    });
  };

  const jumpToSection = (index: number) => {
    const headings = bodyRef.current?.querySelectorAll("h1, h2, h3");
    headings?.[index]?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const archived = plan?.status === "archived";

  return (
    <aside
      aria-label={gt("Plan")}
      className="flex min-h-0 w-[min(56rem,55%)] shrink-0 flex-col border-l border-border bg-background"
    >
      <header className="flex flex-col gap-2 border-b border-border/60 px-4 py-3">
        <div className="flex items-start gap-2">
          <h2 className="min-w-0 flex-1 text-base font-semibold leading-snug">
            {plan?.title ?? planId}
          </h2>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt("Refresh plan")}
            onClick={detail.refresh}
            disabled={detail.isPending}
          >
            <RefreshIcon size="sm" refreshing={detail.isPending} />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt("Close plan")}
            onClick={props.onClose}
          >
            <XIcon />
          </Button>
        </div>
        {plan ? (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <PlanStatusChip status={plan.status} />
            <PlanStageChip stage={plan.stage} />
            {(plan.tags ?? []).map((tag) => (
              <PlanTagChip key={tag} tag={tag} />
            ))}
            <PlanProgressMeter progress={plan.progress} />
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
            {plan.created ? (
              <span>
                <T>
                  · Created{" "}
                  <Var>
                    <RelativeTime timestamp={plan.created} />
                  </Var>
                </T>
              </span>
            ) : null}
            <span className="font-mono">· {plan.id}</span>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5">
          <Menu>
            <MenuTrigger
              render={<Button size="xs" variant="outline" />}
              disabled={!canWrite || busy !== null || !detail.data}
            >
              <CircleDotIcon className="size-3.5" />
              <T>Status</T>
              <ChevronDownIcon className="size-3" />
            </MenuTrigger>
            <MenuPopup align="start">
              <MenuItem
                disabled={plan?.status === "active"}
                onClick={() =>
                  void runLifecycle(
                    { kind: "status", status: "active" },
                    archived ? gt("Restore to active") : gt("Mark active"),
                  )
                }
              >
                <RotateCcwIcon />
                {archived ? gt("Restore to active") : gt("Mark active")}
              </MenuItem>
              <MenuItem
                disabled={plan?.status === "completed"}
                onClick={() =>
                  void runLifecycle({ kind: "status", status: "completed" }, gt("Mark completed"))
                }
              >
                <CheckCircle2Icon />
                <T>Mark completed</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
          <Menu>
            <MenuTrigger
              render={<Button size="xs" variant="outline" />}
              disabled={!canWrite || busy !== null || !detail.data}
            >
              <WorkflowIcon className="size-3.5" />
              <T>Stage</T>
              <ChevronDownIcon className="size-3" />
            </MenuTrigger>
            <MenuPopup align="start">
              <MenuGroup>
                <MenuGroupLabel>
                  <T>Move to stage</T>
                </MenuGroupLabel>
                {SETTABLE_STAGES.map((stage) => (
                  <MenuItem
                    key={stage}
                    disabled={plan?.stage === stage}
                    onClick={() =>
                      void runLifecycle(
                        { kind: "stage", stage },
                        gt("Move to {stage}", { stage: stageLabel(stage, messages) }),
                      )
                    }
                  >
                    {stageLabel(stage, messages)}
                  </MenuItem>
                ))}
              </MenuGroup>
            </MenuPopup>
          </Menu>
          <Button
            size="xs"
            variant="outline"
            disabled={!canWrite || busy !== null || !detail.data || archived}
            onClick={() => setConfirmArchive(true)}
          >
            <ArchiveIcon className="size-3.5" />
            <T>Archive</T>
          </Button>
          <span className="mx-1 h-4 w-px bg-border" aria-hidden />
          <Menu>
            <MenuTrigger
              render={<Button size="xs" variant="outline" />}
              disabled={!plan || liveProjects.length === 0}
            >
              <MessageSquarePlusIcon className="size-3.5" />
              <T>Start thread</T>
              <ChevronDownIcon className="size-3" />
            </MenuTrigger>
            <MenuPopup align="start" className="max-h-80">
              {suggested ? (
                <>
                  <MenuGroup>
                    <MenuGroupLabel>
                      <T>Named in this plan</T>
                    </MenuGroupLabel>
                    <MenuItem onClick={() => void startThread(suggested)}>
                      {suggested.title}
                    </MenuItem>
                  </MenuGroup>
                  {otherProjects.length > 0 ? <MenuSeparator /> : null}
                </>
              ) : null}
              {otherProjects.map((project) => (
                <MenuItem key={project.id} onClick={() => void startThread(project)}>
                  {project.title}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void openFile()}
            disabled={!plan || availableEditors.length === 0}
          >
            <FileTextIcon className="size-3.5" />
            <T>Open file</T>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void openDashboard()}
            disabled={!canServe || busy !== null}
            aria-busy={busy === "dashboard"}
          >
            <ExternalLinkIcon className="size-3.5" />
            <T>Open in Plan Manager</T>
          </Button>
          <Button size="xs" variant="ghost" onClick={() => copyToClipboard(planId, undefined)}>
            <CopyIcon className="size-3.5" />
            <T>Copy id</T>
          </Button>
        </div>
        {canWrite ? null : (
          <p className="text-2xs text-muted-foreground">
            <T>Status, stage and archive need file write access on this environment.</T>
          </p>
        )}
      </header>
      <div className="flex min-h-0 flex-1">
        {sections.length > 1 ? (
          <nav
            aria-label={gt("Plan sections")}
            className="hidden w-52 shrink-0 overflow-y-auto border-r border-border/60 py-3 text-xs @5xl/plans:block"
          >
            {sections.map((section, index) => (
              <button
                // oxlint-disable-next-line react/no-array-index-key -- headings can repeat; order is their identity
                key={`${index}:${section.text}`}
                type="button"
                onClick={() => jumpToSection(index)}
                className="block w-full truncate px-3 py-1 text-left text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                style={{ paddingLeft: `${0.75 + (section.level - 1) * 0.75}rem` }}
              >
                {section.text}
              </button>
            ))}
          </nav>
        ) : null}
        <div ref={bodyRef} className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          {detail.data ? (
            <ChatMarkdown
              text={detail.data.body}
              cwd={parentDirectory(detail.data.path)}
              environmentId={environmentId}
              className="mx-auto max-w-4xl px-6 py-5"
            />
          ) : detail.error !== null ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>
                  <T>Could not load this plan</T>
                </EmptyTitle>
                <EmptyDescription>{detail.error}</EmptyDescription>
              </EmptyHeader>
              <Button size="sm" variant="outline" onClick={detail.refresh}>
                <T>Retry</T>
              </Button>
            </Empty>
          ) : (
            <div className="flex h-full items-center justify-center">
              <Spinner />
            </div>
          )}
        </div>
      </div>
      <AlertDialog open={confirmArchive} onOpenChange={setConfirmArchive}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Archive "<Var>{plan?.title ?? planId}</Var>"?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                Plan Manager marks it archived and moves the file into the library's archive folder.
                You can restore it to active later.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={!canWrite || busy !== null}
              onClick={() => {
                setConfirmArchive(false);
                void runLifecycle({ kind: "archive" }, gt("Archive plan"));
              }}
            >
              <T>Archive</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </aside>
  );
}
