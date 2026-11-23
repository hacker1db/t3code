import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  IssueTrackerKind,
  type EnvironmentId,
  type ProjectBoard,
  type ProjectBoardError,
  type ProjectBoardItem,
  type ProjectId,
} from "@t3tools/contracts";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import {
  CircleDotIcon,
  CircleCheckIcon,
  CircleSlashIcon,
  ColumnsIcon,
  ExternalLinkIcon,
  KanbanSquareIcon,
  LayoutListIcon,
  ListTreeIcon,
  MessageSquareIcon,
  NotebookPenIcon,
  EyeOffIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { IssueDetailPanel } from "~/components/issue/IssueDetailPanel";
import {
  PULL_REQUEST_ROW_CLASS,
  PULL_REQUEST_ROW_NUMBER_CLASS,
  PullRequestRowAuthor,
  PullRequestRowLines,
} from "~/components/pullRequest/PullRequestListRow";
import { PullRequestDetailPanel } from "~/components/pullRequest/PullRequestDetailPanel";
import { PullRequestListGhost } from "~/components/pullRequest/PullRequestGhosts";
import { PullRequestSearchInput } from "~/components/pullRequest/PullRequestListFilters";
import {
  PullRequestActorAvatar,
  PullRequestLabelChip,
} from "~/components/pullRequest/pullRequestPresentation";
import { PULL_REQUEST_STATE_PRESENTATION } from "~/components/pullRequest/pullRequestIcons";
import { PullRequestsUnavailableState } from "~/components/pullRequest/PullRequestsUnavailableState";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "~/components/WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "~/components/ui/menu";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { Separator } from "~/components/ui/separator";
import { SidebarInset } from "~/components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { isElectron } from "~/env";
import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { isTerminalFocused } from "~/lib/terminalFocus";
import { useEnvironments } from "~/state/environments";
import { projectBoardRead, projectBoardReadMore } from "~/state/projectBoards";
import { useEnvironmentQuery } from "~/state/query";
import { useDebouncedValue } from "~/state/queries";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  PROJECT_BOARD_OPTION_COLOR,
  configuredProjectBoards,
  defaultGroupField,
  groupProjectBoardItems,
  mergeProjectBoardItems,
  projectBoardLabel,
  type ConfiguredProjectBoard,
  type ProjectBoardSection,
} from "./projectBoards.logic";

export interface ProjectBoardsSearch {
  /** The configured board's id: `${environmentId} ${url}`. */
  readonly board?: string | undefined;
  /** One of the board's own saved views, by number. */
  readonly boardView?: number | undefined;
  /** A single-select field id, or `none` for one flat list. */
  readonly groupBy?: string | undefined;
  /** The host's own filter syntax, laid over the view's. */
  readonly boardFilter?: string | undefined;
  readonly boardLayout?: "list" | "columns" | undefined;
  /** The open item's project-item id. */
  readonly boardItem?: string | undefined;
}

const GITHUB = IssueTrackerKind.make("github");

function getShortcutContext() {
  return {
    terminalFocus: isTerminalFocused(),
    terminalOpen: false,
    previewFocus: false,
    previewOpen: false,
    modelPickerOpen: false,
    isWeb: !isElectron,
    isDesktop: isElectron,
  };
}

function ItemGlyph({ item }: { item: ProjectBoardItem }) {
  const gt = useGT();
  const messages = useMessages();
  const glyph = (() => {
    if (item.kind === "draft") {
      return {
        Icon: NotebookPenIcon,
        tone: "text-muted-foreground",
        label: gt("Draft", { $context: "project board item kind" }),
      };
    }
    if (item.kind === "redacted") {
      return {
        Icon: EyeOffIcon,
        tone: "text-muted-foreground",
        label: gt("Hidden", { $context: "project board item kind" }),
      };
    }
    if (item.kind === "pull-request") {
      const presentation =
        PULL_REQUEST_STATE_PRESENTATION[
          item.state === null ? "open" : item.state === "draft" ? "draft" : item.state
        ];
      return {
        Icon: presentation.Icon,
        tone: presentation.toneClassName,
        label: gt("Pull request, {state}", { state: messages(presentation.label) }),
      };
    }
    if (item.state === "open") {
      return {
        Icon: CircleDotIcon,
        tone: PULL_REQUEST_STATE_PRESENTATION.open.toneClassName,
        label: gt("Open issue"),
      };
    }
    return item.stateReason === "not-planned"
      ? {
          Icon: CircleSlashIcon,
          tone: PULL_REQUEST_STATE_PRESENTATION.draft.toneClassName,
          label: gt("Closed as not planned"),
        }
      : {
          Icon: CircleCheckIcon,
          tone: PULL_REQUEST_STATE_PRESENTATION.merged.toneClassName,
          label: gt("Closed", { $context: "issue state" }),
        };
  })();
  return (
    <Tooltip>
      {/* The row is itself a button, so the trigger stays a span. */}
      <TooltipTrigger render={<span className="inline-flex shrink-0" />}>
        <glyph.Icon aria-label={glyph.label} className={cn("size-4", glyph.tone)} />
      </TooltipTrigger>
      <TooltipPopup>{glyph.label}</TooltipPopup>
    </Tooltip>
  );
}

function ItemRow({
  item,
  selected,
  compact,
  onSelect,
}: {
  item: ProjectBoardItem;
  selected: boolean;
  compact: boolean;
  onSelect: (item: ProjectBoardItem) => void;
}) {
  const gt = useGT();
  const openable = item.url !== null;
  return (
    <div
      className={cn(
        "flex items-center rounded-md",
        compact && "border bg-card",
        selected ? "bg-accent" : openable && "hover:bg-accent/60",
      )}
    >
      <button
        type="button"
        disabled={!openable}
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(item)}
        className={cn(
          PULL_REQUEST_ROW_CLASS,
          "@container/board-row-meta px-3 py-2.5 disabled:cursor-default",
        )}
      >
        <ItemGlyph item={item} />
        <PullRequestRowLines
          number={
            item.number === null ? (
              <span className={PULL_REQUEST_ROW_NUMBER_CLASS}>
                {item.kind === "draft" ? gt("Draft", { $context: "project board item kind" }) : ""}
              </span>
            ) : (
              <span className={PULL_REQUEST_ROW_NUMBER_CLASS}>#{item.number}</span>
            )
          }
          title={item.title}
          status={
            <>
              {item.assignees.length > 0 ? (
                <span className="flex items-center -space-x-1">
                  {item.assignees.slice(0, 3).map((assignee) => (
                    <PullRequestActorAvatar
                      key={assignee.login}
                      actor={assignee}
                      className="ring-1 ring-background"
                    />
                  ))}
                </span>
              ) : null}
              {item.commentCount !== null && item.commentCount > 0 ? (
                <span className="inline-flex items-center gap-0.5 tabular-nums">
                  <MessageSquareIcon aria-hidden className="size-3" />
                  {item.commentCount}
                </span>
              ) : null}
            </>
          }
          meta={
            <>
              {item.author ? <PullRequestRowAuthor actor={item.author} /> : null}
              {item.repository ? <span className="truncate">{item.repository}</span> : null}
              {item.labels.length > 0 ? (
                <span className="hidden min-w-0 items-center gap-1 @xl/board-row-meta:flex">
                  {item.labels.slice(0, 3).map((label, index) => (
                    <PullRequestLabelChip key={label.name} label={label}>
                      {index === 2 && item.labels.length > 3 ? (
                        <span className="shrink-0">+{item.labels.length - 3}</span>
                      ) : null}
                    </PullRequestLabelChip>
                  ))}
                </span>
              ) : null}
            </>
          }
          updatedAt={item.updatedAt}
        />
      </button>
    </div>
  );
}

function SectionHeader({
  section,
  fieldName,
}: {
  section: ProjectBoardSection;
  fieldName: string | null;
}) {
  const gt = useGT();
  const label =
    section.option?.name ??
    (fieldName === null || section.key === "all"
      ? gt("Items")
      : gt("No {fieldName}", { fieldName }));
  return (
    <div className="flex items-center gap-2 px-3 pb-1 text-xs font-medium text-muted-foreground/70">
      <span
        aria-hidden
        className={cn(
          "size-2.5 shrink-0 rounded-full",
          (section.option?.color && PROJECT_BOARD_OPTION_COLOR[section.option.color]) ||
            "bg-muted-foreground/40",
        )}
      />
      <h2 className="shrink-0">{label}</h2>
      <span className="shrink-0 tabular-nums text-muted-foreground/50">{section.items.length}</span>
      <Separator className="min-w-2 flex-1" />
    </div>
  );
}

function RadioMenu<Value extends string>({
  label,
  icon,
  current,
  value,
  options,
  onChange,
}: {
  label: string;
  icon: ReactNode;
  current: string;
  value: Value;
  options: ReadonlyArray<{ value: Value; label: string }>;
  onChange: (value: Value) => void;
}) {
  return (
    <Menu>
      <MenuTrigger aria-label={`${label}: ${current}`} render={<Button variant="outline" />}>
        {icon}
        <span className="max-w-48 truncate">{current}</span>
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuRadioGroup value={value} onValueChange={(next) => onChange(next as Value)}>
          {options.map((option) => (
            <MenuRadioItem key={option.value} value={option.value}>
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function boardFailureState(
  failure: unknown,
  error: string,
  retry: () => void,
  refreshing: boolean,
  resolve: MessageResolver,
): ReactNode {
  const boardError =
    typeof failure === "object" &&
    failure !== null &&
    (failure as { _tag?: unknown })._tag === "ProjectBoardError"
      ? (failure as ProjectBoardError)
      : null;
  if (boardError?.reason === "missing-scope") {
    return (
      <Empty>
        <EmptyMedia variant="icon">
          <KanbanSquareIcon />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle>
            <T>
              Grant <Var>{boardError.requiredScope ?? "read:project"}</Var> to read boards
            </T>
          </EmptyTitle>
          <EmptyDescription>
            <T>
              GitHub Projects need the{" "}
              <code>
                <Var>{boardError.requiredScope ?? "read:project"}</Var>
              </code>{" "}
              scope, which a default GitHub CLI sign-in does not have. On the machine running this
              environment, run <code>gh auth refresh -s read:project</code> (or give the T3 Code
              GitHub App access to Projects), then refresh.
            </T>
          </EmptyDescription>
        </EmptyHeader>
        <Button size="sm" variant="outline" onClick={retry} disabled={refreshing}>
          <T>Refresh</T>
        </Button>
      </Empty>
    );
  }
  return (
    <PullRequestsUnavailableState
      title={resolve(msg("Could not load this board"))}
      error={boardError?.detail ?? error}
      onRetry={retry}
      refreshing={refreshing}
    />
  );
}

export function ProjectBoardsPage() {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate({ from: "/project-boards" });
  const search = useSearch({ from: "/_chat/project-boards" });
  const { environments } = useEnvironments();

  const boards = configuredProjectBoards(
    environments.map((environment) => ({
      environmentId: environment.environmentId,
      settings: environment.serverConfig?.settings ?? null,
    })),
  );
  const environmentLabels = new Map(environments.map((e) => [e.environmentId, e.label] as const));
  const board: ConfiguredProjectBoard | null =
    boards.find((candidate) => candidate.id === search.board) ?? boards[0] ?? null;

  const updateSearch = (patch: Partial<Record<keyof ProjectBoardsSearch, unknown>>) => {
    const merged = { ...search, ...patch } as ProjectBoardsSearch;
    const next: ProjectBoardsSearch = {
      ...(merged.board ? { board: merged.board } : {}),
      ...(merged.boardView ? { boardView: merged.boardView } : {}),
      ...(merged.groupBy ? { groupBy: merged.groupBy } : {}),
      ...(merged.boardFilter ? { boardFilter: merged.boardFilter } : {}),
      ...(merged.boardLayout ? { boardLayout: merged.boardLayout } : {}),
      ...(merged.boardItem ? { boardItem: merged.boardItem } : {}),
    };
    void navigate({ search: next });
  };

  const debouncedFilter = useDebouncedValue(search.boardFilter ?? "", 400);

  // The view the board was opened at, from the URL in Settings, until another is chosen.
  const viewNumber = search.boardView ?? board?.ref.view;
  // A view's own filter is read on the first answer, so the first read asks for it by number.
  const [viewFilters, setViewFilters] = useState<ReadonlyMap<string, string>>(new Map());
  const viewFilter =
    board === null || viewNumber === undefined
      ? ""
      : (viewFilters.get(`${board.id} ${viewNumber}`) ?? "");
  const filter = [viewFilter, debouncedFilter].filter((part) => part.trim()).join(" ");

  const input = board === null ? null : { url: board.url, ...(filter ? { filter } : {}) };
  const query = useEnvironmentQuery(
    board === null || input === null
      ? null
      : projectBoardRead({ environmentId: board.environmentId, input }),
  );
  const data: ProjectBoard | null = query.data;

  // Remember each view's filter as soon as a read names it.
  if (board !== null && data !== null) {
    const missing = data.views.filter((view) => !viewFilters.has(`${board.id} ${view.number}`));
    if (missing.length > 0) {
      const next = new Map(viewFilters);
      for (const view of missing) next.set(`${board.id} ${view.number}`, view.filter);
      setViewFilters(next);
    }
  }

  const readKey = JSON.stringify([board?.id ?? null, filter, query.dataUpdatedAt]);
  const [more, setMore] = useState<{
    key: string;
    items: ReadonlyArray<ProjectBoardItem>;
    cursor: string | null;
    failure: string | null;
  } | null>(null);
  const held = more?.key === readKey ? more : null;
  const items =
    data === null
      ? []
      : held === null
        ? data.items
        : mergeProjectBoardItems(data.items, held.items);
  const nextCursor = held === null ? (data?.nextCursor ?? null) : held.cursor;
  const readMore = useAtomCommand(projectBoardReadMore, { reportFailure: false });
  const [loadingMore, setLoadingMore] = useState(false);
  const loadMore = async () => {
    if (board === null || input === null || nextCursor === null || loadingMore) return;
    setLoadingMore(true);
    const result = await readMore({
      environmentId: board.environmentId,
      input: { ...input, cursor: nextCursor },
    });
    setLoadingMore(false);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      setMore({
        key: readKey,
        items: held?.items ?? [],
        cursor: nextCursor,
        failure: failure instanceof Error ? failure.message : gt("The next items failed to load."),
      });
      return;
    }
    setMore({
      key: readKey,
      items: [...(held?.items ?? []), ...result.value.items],
      cursor: result.value.nextCursor,
      failure: null,
    });
  };

  const groupField =
    data === null
      ? null
      : search.groupBy === "none"
        ? null
        : (data.fields.find((field) => field.id === search.groupBy) ??
          defaultGroupField(data, viewNumber));
  const sections = groupProjectBoardItems(items, groupField);
  const chosenView = data?.views.find((view) => view.number === viewNumber) ?? null;
  const layout = search.boardLayout ?? (chosenView?.layout === "board" ? "columns" : "list");

  const selected = items.find((item) => item.id === search.boardItem) ?? null;
  const selectItem = (item: ProjectBoardItem) => {
    if (item.url === null) return;
    if (item.projectId === null || item.number === null || item.repository === null) {
      window.open(item.url, "_blank", "noopener,noreferrer");
      return;
    }
    updateSearch({ boardItem: item.id });
  };

  const header = (
    <WorkspacePageHeader
      electron={isElectron}
      reserveNativeControls
      className="relative bg-background"
    >
      <WorkspaceBreadcrumb ariaLabel={gt("Project boards breadcrumb")}>
        <WorkspaceBreadcrumbItem current={data === null}>
          <h1 className="truncate">
            <T>Project boards</T>
          </h1>
        </WorkspaceBreadcrumbItem>
        {data !== null ? (
          <WorkspaceBreadcrumbItem current>
            <span className="truncate">{data.title}</span>
          </WorkspaceBreadcrumbItem>
        ) : null}
      </WorkspaceBreadcrumb>
      <div className="min-w-0 flex-1" />
    </WorkspacePageHeader>
  );

  if (boards.length === 0) {
    return (
      <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        {header}
        <WorkspacePageContainer width="expanded" className="min-h-full gap-4">
          <Empty>
            <EmptyMedia variant="icon">
              <KanbanSquareIcon />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>
                <T>No project boards yet</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>
                  Add a GitHub project's URL, like{" "}
                  <Var>{"https://github.com/users/you/projects/1"}</Var>, under Settings → Source
                  control → Project boards.
                </T>
              </EmptyDescription>
            </EmptyHeader>
            <Button size="sm" variant="outline" render={<Link to="/settings/source-control" />}>
              <T>Open settings</T>
            </Button>
          </Empty>
        </WorkspacePageContainer>
      </SidebarInset>
    );
  }

  const boardOptions = boards.map((candidate) => ({
    value: candidate.id,
    label:
      boards.some(
        (other) => other.id !== candidate.id && other.environmentId !== candidate.environmentId,
      ) && environmentLabels.has(candidate.environmentId)
        ? `${projectBoardLabel(candidate)} (${environmentLabels.get(candidate.environmentId)})`
        : projectBoardLabel(candidate),
  }));

  const renderSections = (): ReactNode => {
    if (layout === "columns") {
      return (
        <div className="flex min-h-0 gap-3 overflow-x-auto pb-2">
          {sections.map((section) => (
            <section
              key={section.key}
              className="flex w-80 shrink-0 flex-col gap-1.5 rounded-lg bg-muted/40 p-2"
            >
              <SectionHeader section={section} fieldName={groupField?.name ?? null} />
              {section.items.map((item) => (
                <ItemRow
                  key={item.id}
                  item={item}
                  compact
                  selected={selected?.id === item.id}
                  onSelect={selectItem}
                />
              ))}
            </section>
          ))}
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-5">
        {sections
          .filter((section) => section.items.length > 0 || sections.length <= 1)
          .map((section) => (
            <section key={section.key} className="flex flex-col gap-0.5">
              <SectionHeader section={section} fieldName={groupField?.name ?? null} />
              {section.items.map((item) => (
                <ItemRow
                  key={item.id}
                  item={item}
                  compact={false}
                  selected={selected?.id === item.id}
                  onSelect={selectItem}
                />
              ))}
            </section>
          ))}
      </div>
    );
  };

  const body: ReactNode =
    data === null && query.isPending ? (
      <PullRequestListGhost />
    ) : data === null && query.error !== null ? (
      boardFailureState(query.failure, query.error, query.refresh, query.isPending, messages)
    ) : data === null ? null : (
      <div className="flex flex-col gap-4">
        {query.error !== null ? (
          <div className="rounded-lg border border-warning/30 bg-warning-surface px-3 py-2 text-xs">
            <T>
              <Var>{query.error}</Var> Showing the items that loaded.
            </T>
          </div>
        ) : null}
        <p className="px-3 text-xs text-muted-foreground">
          {items.length === data.totalCount
            ? gt("{count, plural, one {{count} item} other {{count} items}}", {
                count: data.totalCount,
              })
            : gt("{loaded} of {total} items", { loaded: items.length, total: data.totalCount })}
          {filter ? (
            <>
              {" "}
              <T>
                matching{" "}
                <code>
                  <Var>{filter}</Var>
                </code>
              </T>
            </>
          ) : null}
          {data.closed ? ` · ${gt("this project is closed")}` : null}
        </p>
        {items.length === 0 ? (
          <p className="px-3 text-sm text-muted-foreground">
            {filter
              ? gt("Nothing on the board matches that filter.")
              : gt("This board has no items.")}
          </p>
        ) : (
          renderSections()
        )}
        {nextCursor !== null ? (
          <div className="flex items-center gap-2 px-3">
            {held?.failure ? <p className="text-xs text-destructive">{held.failure}</p> : null}
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={loadingMore}
              onClick={() => void loadMore()}
            >
              {loadingMore ? gt("Loading…") : held?.failure ? gt("Retry") : gt("Load more")}
            </Button>
          </div>
        ) : null}
      </div>
    );

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="relative flex min-h-0 flex-1">
        <div
          {...workspaceAreaProps("project-boards", 1, gt("Project boards"))}
          className="@container/board-list flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background"
        >
          {header}
          <div className="topbar-scroll-fade scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
            <WorkspacePageContainer width="expanded" className="min-h-full gap-4">
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 basis-full @lg/board-list:min-w-48 @lg/board-list:basis-0 @lg/board-list:flex-1">
                  <PullRequestSearchInput
                    value={search.boardFilter ?? ""}
                    label={gt("Filter board items")}
                    placeholder={gt("Filter items, or {example}", {
                      example: "status:Todo label:bug assignee:@me",
                    })}
                    busy={
                      (search.boardFilter ?? "") !== debouncedFilter ||
                      (data !== null && query.isPending)
                    }
                    onChange={(boardFilter) =>
                      updateSearch({ boardFilter: boardFilter || undefined })
                    }
                    onSubmit={(boardFilter) =>
                      updateSearch({ boardFilter: boardFilter || undefined })
                    }
                  />
                </div>
                {boardOptions.length > 1 ? (
                  <RadioMenu
                    label={gt("Board")}
                    icon={<KanbanSquareIcon aria-hidden className="size-4" />}
                    current={
                      boardOptions.find((option) => option.value === board?.id)?.label ??
                      gt("Board")
                    }
                    value={board?.id ?? ""}
                    options={boardOptions}
                    onChange={(id) =>
                      updateSearch({
                        board: id,
                        boardView: undefined,
                        groupBy: undefined,
                        boardItem: undefined,
                      })
                    }
                  />
                ) : null}
                {data !== null && data.views.length > 0 ? (
                  <RadioMenu
                    label={gt("View", { $context: "noun, a saved board view" })}
                    icon={<LayoutListIcon aria-hidden className="size-4" />}
                    current={chosenView?.name ?? gt("All items")}
                    value={viewNumber === undefined ? "" : String(viewNumber)}
                    options={[
                      { value: "", label: gt("All items") },
                      ...data.views.map((view) => ({
                        value: String(view.number),
                        label: view.filter ? `${view.name} · ${view.filter}` : view.name,
                      })),
                    ]}
                    onChange={(value) =>
                      updateSearch({
                        boardView: value ? Number(value) : undefined,
                        groupBy: undefined,
                        boardLayout: undefined,
                      })
                    }
                  />
                ) : null}
                {data !== null ? (
                  <RadioMenu
                    label={gt("Group by")}
                    icon={<ListTreeIcon aria-hidden className="size-4" />}
                    current={groupField?.name ?? gt("No grouping")}
                    value={groupField?.id ?? "none"}
                    options={[
                      ...data.fields.map((field) => ({ value: field.id, label: field.name })),
                      { value: "none", label: gt("No grouping") },
                    ]}
                    onChange={(groupBy) => updateSearch({ groupBy })}
                  />
                ) : null}
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon"
                        variant="outline"
                        aria-label={
                          layout === "columns" ? gt("Show as a list") : gt("Show as columns")
                        }
                        onClick={() =>
                          updateSearch({ boardLayout: layout === "columns" ? "list" : "columns" })
                        }
                      />
                    }
                  >
                    {layout === "columns" ? (
                      <LayoutListIcon aria-hidden className="size-4" />
                    ) : (
                      <ColumnsIcon aria-hidden className="size-4" />
                    )}
                  </TooltipTrigger>
                  <TooltipPopup>
                    {layout === "columns" ? gt("Show as a list") : gt("Show as columns")}
                  </TooltipPopup>
                </Tooltip>
                <Button
                  size="icon"
                  variant="outline"
                  aria-label={gt("Refresh board")}
                  onClick={() => {
                    setMore(null);
                    query.refresh();
                  }}
                  disabled={query.isPending}
                >
                  <RefreshIcon size="md" refreshing={query.isPending} />
                </Button>
                {board !== null ? (
                  <Button
                    size="icon"
                    variant="outline"
                    aria-label={gt("Open the board on GitHub")}
                    render={
                      <a
                        href={
                          viewNumber === undefined ? board.url : `${board.url}/views/${viewNumber}`
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                      />
                    }
                  >
                    <ExternalLinkIcon aria-hidden className="size-4" />
                  </Button>
                ) : null}
              </div>
              {body}
            </WorkspacePageContainer>
          </div>
        </div>
        {selected !== null && board !== null && selected.projectId !== null ? (
          <aside className="flex min-h-0 w-[min(640px,50%)] shrink-0 flex-col border-l bg-background">
            <div className="flex h-10 shrink-0 items-center justify-end gap-1 border-b px-2">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt("Close item")}
                onClick={() => updateSearch({ boardItem: undefined })}
              >
                <XIcon aria-hidden className="size-3.5" />
              </Button>
            </div>
            <div className="min-h-0 flex-1">
              <BoardItemDetail
                key={selected.id}
                environmentId={board.environmentId}
                host={board.ref.host}
                item={selected}
                projectId={selected.projectId}
                shortcutsEnabled={false}
              />
            </div>
          </aside>
        ) : null}
      </div>
    </SidebarInset>
  );
}

function BoardItemDetail({
  environmentId,
  host,
  item,
  projectId,
  shortcutsEnabled,
}: {
  environmentId: EnvironmentId;
  host: string;
  item: ProjectBoardItem;
  projectId: ProjectId;
  shortcutsEnabled: boolean;
}) {
  if (item.repository === null || item.number === null) return null;
  if (item.kind === "pull-request") {
    return (
      <PullRequestDetailPanel
        getShortcutContext={getShortcutContext}
        shortcutsEnabled={shortcutsEnabled}
        environmentId={environmentId}
        reference={{ projectId, repository: item.repository, number: item.number, host }}
      />
    );
  }
  return (
    <IssueDetailPanel
      environmentId={environmentId}
      reference={{
        projectId,
        tracker: GITHUB,
        host,
        scope: item.repository,
        key: String(item.number),
      }}
    />
  );
}
