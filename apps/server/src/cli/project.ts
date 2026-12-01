import {
  AuthStandardClientScopes,
  CommandId,
  EnvironmentHttpCommonError,
  Project,
  PROJECT_TRACKED_FOLDERS_MAX,
  type ProjectMutation,
  type ProjectSnapshot,
  ProjectId,
  ProjectScript,
  ProviderInstanceId,
  isUnconfiguredDefaultInstanceEnabled,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  type ProjectProviderInstanceOverride,
  type ServerSettings as ServerSettingsData,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { ChildProcessSpawner } from "effect/process";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag, GlobalFlag } from "effect/cli";
import { FetchHttpClient, HttpClient, HttpClientError } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import type * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { projectMutationOperation } from "../project/ProjectMutation.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { discoverFolders, mergeProjectFolders } from "../workspace/WorkspaceFolders.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { type CliAuthLocationFlags, projectLocationFlags, resolveCliAuthConfig } from "./config.ts";
import { projectCloneCommand, projectNewCommand } from "./projectNew.ts";
import * as RunningServer from "./runningServer.ts";
import { launchModelSelection, terminalSafe } from "./thread.ts";
import { PRODUCT_SHORT_NAME } from "@t3tools/brand";

type ProjectMutationTarget = {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
};

type ProjectCliDispatchCommand = ProjectMutation;

const isEnvironmentHttpCommonError = Schema.is(EnvironmentHttpCommonError);

export class ProjectCommandIdGenerationError extends Schema.TaggedError<ProjectCommandIdGenerationError>()(
  "ProjectCommandIdGenerationError",
  {
    operation: Schema.Literal("generateProjectCommandId"),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to generate a project command identifier.";
  }
}

export class ProjectLiveServerDeclaredResponseError extends Schema.TaggedError<ProjectLiveServerDeclaredResponseError>()(
  "ProjectLiveServerDeclaredResponseError",
  {
    operation: Schema.Literal("callLiveServer"),
    code: Schema.String,
    traceId: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Server request failed (${this.code}, trace ${this.traceId}).`;
  }
}

export class ProjectLiveServerUndeclaredStatusError extends Schema.TaggedError<ProjectLiveServerUndeclaredStatusError>()(
  "ProjectLiveServerUndeclaredStatusError",
  {
    operation: Schema.Literal("callLiveServer"),
    status: Schema.Int,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Server request failed with undeclared status ${this.status}.`;
  }
}

export class ProjectTitleEmptyError extends Schema.TaggedError<ProjectTitleEmptyError>()(
  "ProjectTitleEmptyError",
  {
    operation: Schema.Literal("validateProjectTitle"),
    title: Schema.String,
  },
) {
  override get message(): string {
    return "Project title cannot be empty.";
  }
}

export class ProjectIdentifierEmptyError extends Schema.TaggedError<ProjectIdentifierEmptyError>()(
  "ProjectIdentifierEmptyError",
  {
    operation: Schema.Literal("resolveProjectTarget"),
    identifier: Schema.String,
  },
) {
  override get message(): string {
    return "Project identifier cannot be empty.";
  }
}

export class ProjectNotFoundError extends Schema.TaggedError<ProjectNotFoundError>()(
  "ProjectNotFoundError",
  {
    operation: Schema.Literal("resolveProjectTarget"),
    identifier: Schema.String,
    normalizedWorkspaceRoot: Schema.optional(Schema.String),
    activeProjectCount: Schema.Number,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `No active project found for '${this.identifier}'.`;
  }
}

export class ProjectAlreadyExistsError extends Schema.TaggedError<ProjectAlreadyExistsError>()(
  "ProjectAlreadyExistsError",
  {
    operation: Schema.Literal("addProject"),
    projectId: ProjectId,
    workspaceRoot: Schema.String,
  },
) {
  override get message(): string {
    return `An active project already exists for '${this.workspaceRoot}'.`;
  }
}

export class ProjectTooManyTrackedFoldersError extends Schema.TaggedError<ProjectTooManyTrackedFoldersError>()(
  "ProjectTooManyTrackedFoldersError",
  {
    operation: Schema.Literal("addProject"),
    count: Schema.Number,
    max: Schema.Number,
  },
) {
  override get message(): string {
    return `--track names ${this.count} folders, but a project tracks at most ${this.max}.`;
  }
}

export class ProjectTrackedFolderEmptyError extends Schema.TaggedError<ProjectTrackedFolderEmptyError>()(
  "ProjectTrackedFolderEmptyError",
  { operation: Schema.Literal("addProject") },
) {
  override get message(): string {
    return "--track folder path cannot be empty.";
  }
}

export class ProjectPathEmptyError extends Schema.TaggedError<ProjectPathEmptyError>()(
  "ProjectPathEmptyError",
  { operation: Schema.Literal("addProject") },
) {
  override get message(): string {
    return "Project path cannot be empty.";
  }
}

export const ProjectCommandError = Schema.Union([
  ProjectCommandIdGenerationError,
  ProjectLiveServerDeclaredResponseError,
  ProjectLiveServerUndeclaredStatusError,
  ProjectTitleEmptyError,
  ProjectIdentifierEmptyError,
  ProjectNotFoundError,
  ProjectAlreadyExistsError,
  ProjectTooManyTrackedFoldersError,
  ProjectTrackedFolderEmptyError,
  ProjectPathEmptyError,
]);
export type ProjectCommandError = typeof ProjectCommandError.Type;

/** Names a server's error answer; unanswered requests pass through for `changeState`. */
function projectCommandErrorFromServerAnswer<E>(cause: E) {
  if (isEnvironmentHttpCommonError(cause)) {
    return new ProjectLiveServerDeclaredResponseError({
      operation: "callLiveServer",
      code: cause.code,
      traceId: cause.traceId,
      cause,
    });
  }
  if (HttpClientError.isHttpClientError(cause) && cause.response !== undefined) {
    return new ProjectLiveServerUndeclaredStatusError({
      operation: "callLiveServer",
      status: cause.response.status,
      cause,
    });
  }
  return cause;
}

const projectCommandUuid = SecureRandom.SecureRandom.pipe(
  Effect.flatMap((random) => random.uuidV4()),
  Effect.mapError(
    (cause) =>
      new ProjectCommandIdGenerationError({
        operation: "generateProjectCommandId",
        cause,
      }),
  ),
);

const makeProjectCliRuntimeLayer = (layerProjectService: typeof RuntimeLayer.layerProjectService) =>
  layerProjectService.pipe(
    Layer.provideMerge(ProjectEnrichmentService.layer),
    Layer.provideMerge(RepositoryIdentityResolver.layer),
    Layer.provideMerge(
      ProjectFaviconResolver.layer.pipe(
        Layer.provide(WorkspacePaths.layer),
        Layer.provide(T3ProjectFileLoader.layer),
      ),
    ),
    Layer.provideMerge(WorkspacePaths.layer),
    Layer.provideMerge(
      ServerSettings.layer.pipe(
        Layer.provide(Layer.merge(ServerSecretStore.layer, ManagedPolicy.layer)),
      ),
    ),
    // Built after acquireServerOwnership; layerCliConfig would contend with this process's own lock.
    Layer.provideMerge(SqlitePersistence.layerConfig),
  );

const normalizeWorkspaceRootForProjectCommand = Effect.fn(
  "normalizeWorkspaceRootForProjectCommand",
)(function* (workspaceRoot: string) {
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  if (workspaceRoot !== workspaceRoot.trimStart()) {
    const path = yield* Path.Path;
    const home = yield* HostProcess.HomeDirectory;
    if (path.parse(expandHomePath(workspaceRoot.trim(), home)).root === "") {
      // Resolving the relative argument first keeps its leading space inside the absolute path.
      return yield* workspacePaths.normalizeWorkspaceRoot(path.resolve(workspaceRoot.trimEnd()));
    }
  }
  return yield* workspacePaths.normalizeWorkspaceRoot(workspaceRoot);
});

const resolveProjectTitle = Effect.fn("resolveProjectTitle")(function* (
  workspaceRoot: string,
  explicitTitle?: string,
) {
  if (explicitTitle !== undefined) {
    const trimmed = explicitTitle.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
    return yield* new ProjectTitleEmptyError({
      operation: "validateProjectTitle",
      title: explicitTitle,
    });
  }

  const path = yield* Path.Path;
  const basename = path.basename(workspaceRoot).trim();
  return basename.length > 0 ? basename : "project";
});

const findActiveProjectTarget = Effect.fn("findActiveProjectTarget")(function* (input: {
  readonly snapshot: ProjectSnapshot;
  readonly identifier: string;
}) {
  const trimmedIdentifier = input.identifier.trim();
  if (trimmedIdentifier.length === 0) {
    return yield* new ProjectIdentifierEmptyError({
      operation: "resolveProjectTarget",
      identifier: input.identifier,
    });
  }

  const activeProjects = input.snapshot.projects.filter((project) => project.deletedAt === null);
  const exactIdMatch = activeProjects.find((project) => project.id === trimmedIdentifier);
  if (exactIdMatch) {
    return {
      id: exactIdMatch.id,
      title: exactIdMatch.title,
      workspaceRoot: exactIdMatch.workspaceRoot,
    } satisfies ProjectMutationTarget;
  }

  const normalizedWorkspaceRootResult = yield* Effect.result(
    normalizeWorkspaceRootForProjectCommand(input.identifier),
  );
  // A stored workspace path still identifies its project after the directory is gone, so a
  // relative or trailing-slash path resolves the same way it would while the directory exists.
  const normalizedWorkspaceRoot =
    normalizedWorkspaceRootResult._tag === "Success"
      ? normalizedWorkspaceRootResult.success
      : normalizedWorkspaceRootResult.failure.normalizedWorkspaceRoot;

  const exactWorkspaceMatch = activeProjects.find(
    (project) => project.workspaceRoot === normalizedWorkspaceRoot,
  );

  const resolved = exactWorkspaceMatch;
  if (!resolved) {
    return yield* new ProjectNotFoundError({
      operation: "resolveProjectTarget",
      identifier: trimmedIdentifier,
      activeProjectCount: activeProjects.length,
      normalizedWorkspaceRoot,
      ...(normalizedWorkspaceRootResult._tag === "Failure"
        ? { cause: normalizedWorkspaceRootResult.failure }
        : {}),
    });
  }

  return {
    id: resolved.id,
    title: resolved.title,
    workspaceRoot: resolved.workspaceRoot,
  } satisfies ProjectMutationTarget;
});

const runProjectMutation = Effect.fn("runProjectMutation")(function* (
  flags: CliAuthLocationFlags,
  run: (input: {
    readonly snapshot: ProjectSnapshot;
    readonly dispatch: (
      command: ProjectCliDispatchCommand,
    ) => Effect.Effect<void, Error, FileSystem.FileSystem | HttpClient.HttpClient | Path.Path>;
    readonly withSettings: <A>(
      use: (settings: ServerSettings.ServerSettingsService["Service"]) => Effect.Effect<A, Error>,
    ) => Effect.Effect<
      A,
      Error,
      | FileSystem.FileSystem
      | Path.Path
      | SecureRandom.SecureRandom
      | ChildProcessSpawner.ChildProcessSpawner
    >;
  }) => Effect.Effect<
    string,
    Error,
    | ChildProcessSpawner.ChildProcessSpawner
    | SecureRandom.SecureRandom
    | FileSystem.FileSystem
    | HttpClient.HttpClient
    | Path.Path
    | WorkspacePaths.WorkspacePaths
  >,
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel);
  const minimumLogLevel = config.logLevel;

  return yield* Effect.gen(function* () {
    const output = yield* RunningServer.changeState({
      scopes: AuthStandardClientScopes,
      viaServer: Effect.fn("project.viaServer")(function* (client) {
        return yield* run({
          snapshot: yield* client.projects.snapshot({ headers: {} }),
          dispatch: (command) =>
            client.projects.mutate({ headers: {}, payload: command } as Parameters<
              typeof client.projects.mutate
            >[0]),
          // The running server watches settings.json, so a write here reaches it.
          withSettings: (use) =>
            ServerSettings.ServerSettingsService.pipe(
              Effect.flatMap(use),
              Effect.provide(
                ServerSettings.layer.pipe(
                  Layer.provide(
                    Layer.mergeAll(
                      ServerSecretStore.layer,
                      SqlitePersistence.layerCliConfig,
                      ManagedPolicy.layer,
                    ),
                  ),
                  Layer.provide(ServerConfig.layer(config)),
                  Layer.provide(Layer.succeed(References.MinimumLogLevel, minimumLogLevel)),
                ),
              ),
            ),
        });
      }, Effect.mapError(projectCommandErrorFromServerAnswer)),
      locally: Effect.promise(() => import("../orchestration-v2/runtimeLayer.ts")).pipe(
        Effect.flatMap(({ layerProjectService }) =>
          Effect.gen(function* () {
            const projects = yield* ProjectService.ProjectService;
            const settingsService = yield* ServerSettings.ServerSettingsService;
            return yield* run({
              snapshot: yield* projects.snapshot,
              dispatch: (command) =>
                projectMutationOperation(projects, command).pipe(Effect.asVoid),
              withSettings: (use) => use(settingsService),
            });
          }).pipe(
            Effect.provide(
              makeProjectCliRuntimeLayer(layerProjectService).pipe(
                Layer.provide(ServerConfig.layer(config)),
                Layer.provide(Layer.succeed(References.MinimumLogLevel, minimumLogLevel)),
              ),
            ),
          ),
        ),
      ),
    });
    yield* Console.log(output);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(EnvironmentAuth.layerRuntime, WorkspacePaths.layer).pipe(
        Layer.provideMerge(FetchHttpClient.layer),
        Layer.provideMerge(ServerConfig.layer(config)),
        Layer.provide(Layer.succeed(References.MinimumLogLevel, minimumLogLevel)),
      ),
    ),
  );
});

const projectAddCommand = Command.make("add", {
  ...projectLocationFlags,
  workspaceRoot: Argument.String("path").pipe(
    Argument.withDescription("Workspace root to add as a project."),
  ),
  title: Flag.String("title").pipe(Flag.withDescription("Optional project title."), Flag.optional),
  track: Flag.String("track").pipe(
    Flag.withDescription(
      "A folder outside the path that the project also works in. Repositories inside the path are found on their own. Repeat for more.",
    ),
    Flag.atLeast(0),
  ),
}).pipe(
  Command.withDescription("Add a project."),
  Command.withHandler((flags) => {
    // path.resolve("") is the current folder, which the user did not name.
    if (flags.workspaceRoot.trim().length === 0) {
      return Effect.fail(new ProjectPathEmptyError({ operation: "addProject" }));
    }
    if (flags.track.some((folder) => folder.trim().length === 0)) {
      return Effect.fail(new ProjectTrackedFolderEmptyError({ operation: "addProject" }));
    }
    return runProjectMutation(
      flags,
      Effect.fn("projectAddMutation")(function* ({
        snapshot,
        dispatch,
      }: {
        readonly snapshot: ProjectSnapshot;
        readonly dispatch: (
          command: ProjectCliDispatchCommand,
        ) => Effect.Effect<void, Error, FileSystem.FileSystem | HttpClient.HttpClient | Path.Path>;
      }) {
        const workspaceRoot = yield* normalizeWorkspaceRootForProjectCommand(flags.workspaceRoot);
        const existingProject = snapshot.projects.find(
          (project) => project.deletedAt === null && project.workspaceRoot === workspaceRoot,
        );
        const path = yield* Path.Path;
        const home = yield* HostProcess.HomeDirectory;
        const named = flags.track
          .map((folder) => {
            const resolved = path.resolve(expandHomePath(folder, home));
            const name = (path.basename(resolved) || resolved).trimStart();
            return {
              path: resolved,
              name: name.slice(0, splitsSurrogatePair(name, 128) ? 127 : 128).trim(),
            };
          })
          .filter(
            (folder, index, all) => all.findIndex((other) => other.path === folder.path) === index,
          );
        // Re-adding an archived project's folder restores it, matching the clients.
        if (existingProject?.archivedAt != null) {
          const title = Option.isSome(flags.title)
            ? yield* resolveProjectTitle(workspaceRoot, flags.title.value)
            : undefined;
          // An update replaces the whole list of added folders.
          const kept = (existingProject.trackedFolders ?? [])
            .filter((folder) => folder.discovered !== true)
            .map((folder) => ({ path: folder.path, name: folder.name }));
          const added = named.filter(
            (folder) => !kept.some((existing) => existing.path === folder.path),
          );
          if (kept.length + added.length > PROJECT_TRACKED_FOLDERS_MAX) {
            return yield* new ProjectTooManyTrackedFoldersError({
              operation: "addProject",
              count: kept.length + added.length,
              max: PROJECT_TRACKED_FOLDERS_MAX,
            });
          }
          yield* dispatch({
            type: "project.update",
            commandId: CommandId.make(yield* projectCommandUuid),
            projectId: existingProject.id,
            archived: false,
            ...(title === undefined ? {} : { title }),
            ...(added.length === 0 ? {} : { trackedFolders: [...kept, ...added] }),
          });
          const unarchived = `Unarchived project ${existingProject.id} (${title ?? existingProject.title}) at ${workspaceRoot}.`;
          return added.length === 0
            ? unarchived
            : `${unarchived} It now also covers ${added.length} more ${added.length === 1 ? "folder" : "folders"}.`;
        }
        if (existingProject) {
          return yield* new ProjectAlreadyExistsError({
            operation: "addProject",
            projectId: existingProject.id,
            workspaceRoot,
          });
        }

        const title = yield* resolveProjectTitle(workspaceRoot, Option.getOrUndefined(flags.title));
        // Found here, not by a running server: this command runs on the server's machine.
        const found = yield* discoverFolders(workspaceRoot);
        if (named.length > PROJECT_TRACKED_FOLDERS_MAX) {
          return yield* new ProjectTooManyTrackedFoldersError({
            operation: "addProject",
            count: named.length,
            max: PROJECT_TRACKED_FOLDERS_MAX,
          });
        }
        const trackedFolders = mergeProjectFolders(found, named);
        const projectId = ProjectId.make(yield* projectCommandUuid);
        yield* dispatch({
          type: "project.create",
          commandId: CommandId.make(yield* projectCommandUuid),
          projectId,
          title,
          workspaceRoot,
          ...(trackedFolders.length === 0 ? {} : { trackedFolders }),
        });
        const added = `Added project ${projectId} (${title}) at ${workspaceRoot}.`;
        if (trackedFolders.length > 0) {
          return `${added} It also covers ${trackedFolders.length} other ${trackedFolders.length === 1 ? "folder" : "folders"}.`;
        }
        return added;
      }),
    );
  }),
);

const projectRemoveCommand = Command.make("remove", {
  ...projectLocationFlags,
  project: Argument.String("project").pipe(
    Argument.withDescription("Project id or workspace root to remove."),
  ),
  force: Flag.Boolean("force").pipe(
    Flag.withDescription("Delete the project and all of its threads."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription("Remove a project."),
  Command.withHandler((flags) =>
    runProjectMutation(
      flags,
      Effect.fn("projectRemoveMutation")(function* ({
        snapshot,
        dispatch,
      }: {
        readonly snapshot: ProjectSnapshot;
        readonly dispatch: (
          command: ProjectCliDispatchCommand,
        ) => Effect.Effect<void, Error, FileSystem.FileSystem | HttpClient.HttpClient | Path.Path>;
      }) {
        const project = yield* findActiveProjectTarget({
          snapshot,
          identifier: flags.project,
        });
        yield* dispatch({
          type: "project.delete",
          commandId: CommandId.make(yield* projectCommandUuid),
          projectId: project.id,
          force: flags.force,
        });
        return `Removed project ${project.id} (${project.title}).`;
      }),
    ),
  ),
);

const projectRenameCommand = Command.make("rename", {
  ...projectLocationFlags,
  project: Argument.String("project").pipe(
    Argument.withDescription("Project id or workspace root to rename."),
  ),
  title: Argument.String("title").pipe(Argument.withDescription("New project title.")),
}).pipe(
  Command.withDescription("Rename a project."),
  Command.withHandler((flags) =>
    runProjectMutation(
      flags,
      Effect.fn("projectRenameMutation")(function* ({
        snapshot,
        dispatch,
      }: {
        readonly snapshot: ProjectSnapshot;
        readonly dispatch: (
          command: ProjectCliDispatchCommand,
        ) => Effect.Effect<void, Error, FileSystem.FileSystem | HttpClient.HttpClient | Path.Path>;
      }) {
        const project = yield* findActiveProjectTarget({
          snapshot,
          identifier: flags.project,
        });
        const nextTitle = yield* resolveProjectTitle(project.workspaceRoot, flags.title);
        if (nextTitle === project.title) {
          return `Project ${project.id} is already named ${nextTitle}.`;
        }

        yield* dispatch({
          type: "project.update",
          commandId: CommandId.make(yield* projectCommandUuid),
          projectId: project.id,
          title: nextTitle,
        });
        return `Renamed project ${project.id} to ${nextTitle}.`;
      }),
    ),
  ),
);

class ProjectSettingsUsageError extends Schema.TaggedError<ProjectSettingsUsageError>()(
  "ProjectSettingsUsageError",
  { detail: Schema.String },
) {
  override get message() {
    return this.detail;
  }
}

const booleanChoice = (name: string, description: string) =>
  Flag.Literals(name, ["true", "false"]).pipe(Flag.withDescription(description), Flag.optional);

const projectSetCommand = Command.make("set", {
  ...projectLocationFlags,
  project: Argument.String("project").pipe(
    Argument.withDescription("Project id or workspace root, such as ."),
  ),
  autoPull: booleanChoice("auto-pull", "Pull the default branch before new threads start."),
  envMode: Flag.Literals("env-mode", ["local", "worktree", "default"]).pipe(
    Flag.withDescription(
      "Where new threads run: the project checkout, a new worktree, or the global default.",
    ),
    Flag.optional,
  ),
  pinned: booleanChoice("pinned", "Pin the project in the sidebar."),
  archived: booleanChoice("archived", "Archive the project. Threads and files are kept."),
  provider: Flag.String("default-provider").pipe(
    Flag.withDescription("Default provider instance for new threads. Pass with --default-model."),
    Flag.optional,
  ),
  model: Flag.String("default-model").pipe(
    Flag.withDescription("Default model slug for new threads. Pass with --default-provider."),
    Flag.optional,
  ),
  option: Flag.String("option").pipe(
    Flag.withDescription("Default model option as id=value. Repeat for more."),
    Flag.atLeast(0),
  ),
  clearDefaultModel: Flag.Boolean("clear-default-model").pipe(
    Flag.withDescription("Drop the project's default model so new threads use the global one."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription(
    "Change a project's settings: auto-pull, thread environment, pin, archive, and default model.",
  ),
  Command.withHandler((flags) =>
    runProjectMutation(
      flags,
      Effect.fn("projectSetMutation")(function* ({ snapshot, dispatch }) {
        const project = yield* findActiveProjectTarget({ snapshot, identifier: flags.project });
        const selection = yield* launchModelSelection(flags).pipe(
          Effect.mapError((error) => new ProjectSettingsUsageError({ detail: error.detail })),
        );
        if (selection !== undefined && flags.clearDefaultModel) {
          return yield* new ProjectSettingsUsageError({
            detail: "--clear-default-model excludes --default-provider and --default-model.",
          });
        }
        const flag = (value: Option.Option<"true" | "false">) =>
          Option.match(value, { onNone: () => undefined, onSome: (choice) => choice === "true" });
        const autoPull = flag(flags.autoPull);
        const pinned = flag(flags.pinned);
        const archived = flag(flags.archived);
        const changes = {
          ...(autoPull === undefined ? {} : { autoPull }),
          ...(pinned === undefined ? {} : { pinned }),
          ...(archived === undefined ? {} : { archived }),
          ...Option.match(flags.envMode, {
            onNone: () => ({}),
            onSome: (mode) => ({ defaultThreadEnvMode: mode === "default" ? null : mode }),
          }),
          ...(selection === undefined
            ? flags.clearDefaultModel
              ? { defaultModelSelection: null }
              : {}
            : {
                defaultModelSelection: {
                  instanceId: ProviderInstanceId.make(selection.instanceId),
                  model: selection.model,
                  ...(selection.options === undefined ? {} : { options: selection.options }),
                },
              }),
        };
        if (Object.keys(changes).length === 0) {
          return yield* new ProjectSettingsUsageError({ detail: "Pass a setting to change." });
        }
        yield* dispatch({
          type: "project.update",
          commandId: CommandId.make(yield* projectCommandUuid),
          projectId: project.id,
          ...changes,
        });
        return `Updated project ${project.id} (${project.title}): ${Object.keys(changes).join(", ")}.`;
      }),
    ),
  ),
);

const encodeScriptsJson = Schema.encodeSync(Schema.fromJsonString(Schema.Array(ProjectScript)));

const projectScriptsCommand = Command.make("scripts", {
  ...projectLocationFlags,
  project: Argument.String("project").pipe(
    Argument.withDescription("Project id or workspace root, such as ."),
  ),
  json: Flag.Boolean("json").pipe(
    Flag.withDescription("Print JSON instead of text."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription("List a project's saved scripts."),
  Command.withHandler((flags) =>
    runProjectMutation(
      flags,
      Effect.fn("projectScripts")(function* ({ snapshot }: { readonly snapshot: ProjectSnapshot }) {
        const target = yield* findActiveProjectTarget({ snapshot, identifier: flags.project });
        const project = snapshot.projects.find((entry) => entry.id === target.id)!;
        if (flags.json) return encodeScriptsJson(project.scripts);
        if (project.scripts.length === 0) return "No scripts.";
        return project.scripts
          .map((script) => {
            const hooks = [
              script.runOnWorktreeCreate ? "on worktree create" : "",
              script.runOnSettle ? "on settle" : "",
            ].filter((hook) => hook.length > 0);
            const suffix = hooks.length === 0 ? "" : `  (${hooks.join(", ")})`;
            return `${terminalSafe(script.id)}  ${terminalSafe(script.name)}  ${terminalSafe(script.command)}${suffix}`;
          })
          .join("\n");
      }),
    ),
  ),
);

const encodeProjectsJson = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Project)));
const encodeProjectJson = Schema.encodeSync(Schema.fromJsonString(Project));

const projectJsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Print JSON instead of text."),
  Flag.withDefault(false),
);

const formatProjectTable = (projects: ReadonlyArray<Project>): string => {
  if (projects.length === 0) return "No projects.";
  const rows = projects.map((project) => [
    project.id,
    project.archivedAt ? `${project.title} (archived)` : project.title,
    project.workspaceRoot,
  ]);
  const header = ["ID", "TITLE", "PATH"];
  const widths = header.map((label, column) =>
    Math.max(label.length, ...rows.map((row) => row[column]!.length)),
  );
  return [header, ...rows]
    .map((row) =>
      row
        .map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column]!)))
        .join("  "),
    )
    .join("\n");
};

const projectListCommand = Command.make("list", {
  ...projectLocationFlags,
  json: projectJsonFlag,
}).pipe(
  Command.withDescription("List projects."),
  Command.withHandler((flags) =>
    runProjectMutation(flags, ({ snapshot }) =>
      Effect.sync(() => {
        const projects = snapshot.projects.filter((project) => project.deletedAt === null);
        return flags.json ? encodeProjectsJson(projects) : formatProjectTable(projects);
      }),
    ),
  ),
);

const projectShowCommand = Command.make("show", {
  ...projectLocationFlags,
  project: Argument.String("project").pipe(
    Argument.withDescription("Project id or workspace root to show."),
  ),
  json: projectJsonFlag,
}).pipe(
  Command.withDescription("Show a project's details."),
  Command.withHandler((flags) =>
    runProjectMutation(
      flags,
      Effect.fn("projectShow")(function* ({ snapshot }: { readonly snapshot: ProjectSnapshot }) {
        const target = yield* findActiveProjectTarget({ snapshot, identifier: flags.project });
        const project = snapshot.projects.find((entry) => entry.id === target.id)!;
        if (flags.json) return encodeProjectJson(project);
        return [
          `ID:         ${project.id}`,
          `Title:      ${project.title}`,
          `Path:       ${project.workspaceRoot}`,
          `Repository: ${project.repositoryIdentity?.webUrl ?? project.repositoryIdentity?.canonicalKey ?? "none"}`,
          `Scripts:    ${project.scripts.length}`,
          `Created:    ${project.createdAt}`,
          `Updated:    ${project.updatedAt}`,
          ...(project.pinnedAt ? [`Pinned:     ${project.pinnedAt}`] : []),
          ...(project.archivedAt ? [`Archived:   ${project.archivedAt}`] : []),
        ].join("\n");
      }),
    ),
  ),
);

class ProjectProvidersUsageError extends Schema.TaggedError<ProjectProvidersUsageError>()(
  "ProjectProvidersUsageError",
  { detail: Schema.String },
) {
  override get message() {
    return this.detail;
  }
}

interface ProjectProviderRow {
  readonly id: string;
  readonly driver: string | null;
  readonly name: string | null;
  readonly globallyEnabled: boolean;
  readonly projectOverride: "allow" | "deny" | null;
  readonly allowed: boolean;
}

/** Configured instances plus the built-in defaults and any id an override already names. */
const projectProviderRows = (
  settings: ServerSettingsData,
  projectId: ProjectId,
): ReadonlyArray<ProjectProviderRow> => {
  const overrides = settings.projectSettingsOverrides[projectId]?.providerInstances ?? {};
  const ids = new Set<string>([
    ...Object.keys(settings.providerInstances),
    ...["codex", "claudeAgent"].filter((id) =>
      isUnconfiguredDefaultInstanceEnabled(ProviderInstanceId.make(id)),
    ),
    ...Object.keys(overrides),
  ]);
  return [...ids].sort().map((id) => {
    const instanceId = ProviderInstanceId.make(id);
    const config = Object.hasOwn(settings.providerInstances, id)
      ? settings.providerInstances[instanceId]
      : undefined;
    const override = Object.hasOwn(overrides, id) ? overrides[instanceId]?.enabled : undefined;
    return {
      id,
      driver: config?.driver ?? null,
      name: config?.displayName ?? null,
      globallyEnabled:
        config === undefined
          ? isUnconfiguredDefaultInstanceEnabled(instanceId)
          : resolveProviderInstanceEnabled(config),
      projectOverride: override === undefined ? null : override ? "allow" : "deny",
      allowed: resolveProjectProviderInstanceEnabled(settings, projectId, instanceId),
    };
  });
};

const formatProviderRows = (rows: ReadonlyArray<ProjectProviderRow>): string => {
  if (rows.length === 0) return "No provider instances.";
  const table = rows.map((row) => [
    row.id,
    row.allowed ? "allowed" : "blocked",
    row.projectOverride === null ? "inherits" : `project ${row.projectOverride}`,
    row.name ?? row.driver ?? "",
  ]);
  const header = ["INSTANCE", "STATUS", "SOURCE", "NAME"];
  const widths = header.map((label, column) =>
    Math.max(label.length, ...table.map((row) => row[column]!.length)),
  );
  return [header, ...table]
    .map((row) =>
      row
        .map((cell, column) => cell.padEnd(widths[column]!))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
};

const encodeProviderRowsJson = (rows: ReadonlyArray<ProjectProviderRow>) => JSON.stringify(rows);

const providerIdsFlag = (name: string, description: string) =>
  Flag.String(name).pipe(Flag.withDescription(description), Flag.atLeast(0));

const projectProvidersCommand = Command.make("providers", {
  ...projectLocationFlags,
  project: Argument.String("project").pipe(
    Argument.withDescription("Project id or workspace root, such as ."),
  ),
  only: providerIdsFlag(
    "only",
    "Allow only these provider instances in the project and block the rest. Repeat for more.",
  ),
  allow: providerIdsFlag("allow", "Allow this provider instance in the project. Repeat for more."),
  deny: providerIdsFlag("deny", "Block this provider instance in the project. Repeat for more."),
  inherit: providerIdsFlag(
    "inherit",
    "Drop the project's rule for this instance so it follows the global setting. Repeat for more.",
  ),
  json: projectJsonFlag,
}).pipe(
  Command.withDescription(
    `Show or set which provider instances (profiles) a project may run. ${PRODUCT_SHORT_NAME} refuses to start a turn on a blocked instance, from any client.`,
  ),
  Command.withHandler((flags) =>
    runProjectMutation(
      flags,
      Effect.fn("projectProviders")(function* ({ snapshot, withSettings }) {
        const target = yield* findActiveProjectTarget({ snapshot, identifier: flags.project });
        const projectId = ProjectId.make(target.id);
        const changing =
          flags.only.length + flags.allow.length + flags.deny.length + flags.inherit.length > 0;
        return yield* withSettings((service) =>
          Effect.gen(function* () {
            let settings = yield* service.getSettings;
            if (changing) {
              const known = new Set(projectProviderRows(settings, projectId).map((row) => row.id));
              const named = [...flags.only, ...flags.allow, ...flags.deny, ...flags.inherit];
              const unknown = named.filter((id) => !known.has(id));
              if (unknown.length > 0) {
                return yield* new ProjectProvidersUsageError({
                  detail: `Unknown provider instance: ${unknown.join(", ")}. Known: ${[...known].join(", ")}.`,
                });
              }
              const current = settings.projectSettingsOverrides[projectId];
              const next: Record<string, ProjectProviderInstanceOverride> = {
                ...current?.providerInstances,
              };
              if (flags.only.length > 0) {
                for (const id of known) next[id] = { enabled: flags.only.includes(id) };
              }
              for (const id of flags.allow) next[id] = { enabled: true };
              for (const id of flags.deny) next[id] = { enabled: false };
              for (const id of flags.inherit) delete next[id];
              settings = yield* service.updateSettings({
                projectSettingsOverrides: {
                  [projectId]: { ...current, providerInstances: next },
                },
              });
            }
            const rows = projectProviderRows(settings, projectId);
            return flags.json ? encodeProviderRowsJson(rows) : formatProviderRows(rows);
          }),
        );
      }),
    ),
  ),
);

export const projectCommand = Command.make("project").pipe(
  Command.withAlias("projects"),
  Command.withDescription("Manage projects."),
  Command.withSubcommands([
    projectListCommand,
    projectShowCommand,
    projectAddCommand,
    projectNewCommand,
    projectCloneCommand,
    projectRemoveCommand,
    projectRenameCommand,
    projectSetCommand,
    projectScriptsCommand,
    projectProvidersCommand,
  ]),
);
