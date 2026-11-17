import {
  parseProjectBoardUrl,
  projectBoardUrl,
  type EnvironmentId,
  type ProjectBoard,
  type ProjectBoardField,
  type ProjectBoardFieldOption,
  type ProjectBoardItem,
  type ProjectBoardRef,
  type ProjectId,
  type ServerSettings,
} from "@t3tools/contracts";

/** A board some environment lists, with the projects that chose it for themselves. */
export interface ConfiguredProjectBoard {
  /** `${environmentId} ${canonical url}`, stable across spellings of the URL. */
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly url: string;
  readonly ref: ProjectBoardRef;
  /** Projects whose own setting names the board; empty when it is the environment's. */
  readonly projectIds: ReadonlyArray<ProjectId>;
}

/**
 * Every board the connected environments list: each environment's own list, then each
 * project's replacement list. A URL that does not name a board is skipped here; Settings says so.
 */
export function configuredProjectBoards(
  environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly settings: Pick<ServerSettings, "projectBoards" | "projectSettingsOverrides"> | null;
  }>,
): ReadonlyArray<ConfiguredProjectBoard> {
  const boards = new Map<string, ConfiguredProjectBoard>();
  const add = (environmentId: EnvironmentId, raw: string, projectId: ProjectId | null) => {
    const ref = parseProjectBoardUrl(raw);
    if (ref === null) return;
    // The view a URL named is a choice made on the page, not part of the board's identity.
    const { view: _view, ...board } = ref;
    const url = projectBoardUrl(board);
    const id = `${environmentId} ${url.toLowerCase()}`;
    const existing = boards.get(id);
    if (existing === undefined) {
      boards.set(id, {
        id,
        environmentId,
        url,
        ref,
        projectIds: projectId === null ? [] : [projectId],
      });
    } else if (projectId !== null && !existing.projectIds.includes(projectId)) {
      boards.set(id, { ...existing, projectIds: [...existing.projectIds, projectId] });
    }
  };
  for (const environment of environments) {
    const settings = environment.settings;
    if (settings === null) continue;
    for (const url of settings.projectBoards) add(environment.environmentId, url, null);
    for (const [projectId, overrides] of Object.entries(settings.projectSettingsOverrides)) {
      for (const url of overrides?.projectBoards ?? []) {
        add(environment.environmentId, url, projectId as ProjectId);
      }
    }
  }
  return [...boards.values()];
}

export function projectBoardLabel(board: Pick<ConfiguredProjectBoard, "ref">): string {
  return `${board.ref.owner} · #${board.ref.number}`;
}

/** The field a board groups by when the page has not been told: the chosen view's, then Status. */
export function defaultGroupField(
  board: Pick<ProjectBoard, "fields" | "views">,
  viewNumber: number | undefined,
): ProjectBoardField | null {
  const view = board.views.find((candidate) => candidate.number === viewNumber);
  const byView =
    view?.groupFieldId === null || view === undefined
      ? undefined
      : board.fields.find((field) => field.id === view.groupFieldId);
  return (
    byView ??
    board.fields.find((field) => field.name.toLowerCase() === "status") ??
    board.fields[0] ??
    null
  );
}

export interface ProjectBoardSection {
  /** The option's id, or `none` for items with the field unset. */
  readonly key: string;
  readonly option: ProjectBoardFieldOption | null;
  readonly items: ReadonlyArray<ProjectBoardItem>;
}

/**
 * Items in the field's option order, as the board's columns are, with unset items last under
 * "No <field>". Every option keeps its section, so an empty column still shows.
 */
export function groupProjectBoardItems(
  items: ReadonlyArray<ProjectBoardItem>,
  field: ProjectBoardField | null,
): ReadonlyArray<ProjectBoardSection> {
  if (field === null) return [{ key: "all", option: null, items }];
  const byOption = new Map<string, ProjectBoardItem[]>(
    field.options.map((option) => [option.id, []]),
  );
  const unset: ProjectBoardItem[] = [];
  for (const item of items) {
    const optionId = item.values[field.id];
    const bucket = optionId === undefined ? undefined : byOption.get(optionId);
    if (bucket === undefined) unset.push(item);
    else bucket.push(item);
  }
  return [
    ...field.options.map((option) => ({
      key: option.id,
      option,
      items: byOption.get(option.id) ?? [],
    })),
    ...(unset.length > 0 ? [{ key: "none", option: null, items: unset }] : []),
  ];
}

/** Rows a continuation repeats replace the held ones, so a move between reads shows once. */
export function mergeProjectBoardItems(
  held: ReadonlyArray<ProjectBoardItem>,
  page: ReadonlyArray<ProjectBoardItem>,
): ReadonlyArray<ProjectBoardItem> {
  const seen = new Set(page.map((item) => item.id));
  return [...held.filter((item) => !seen.has(item.id)), ...page];
}

/** GitHub's option colours as the dot beside a section name. */
export const PROJECT_BOARD_OPTION_COLOR: Record<string, string> = {
  BLUE: "bg-blue-500",
  GRAY: "bg-zinc-400",
  GREEN: "bg-emerald-500",
  ORANGE: "bg-orange-500",
  PINK: "bg-pink-500",
  PURPLE: "bg-violet-500",
  RED: "bg-red-500",
  YELLOW: "bg-amber-400",
};
