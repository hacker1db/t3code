import { SourceControlCloneRepositoryResult } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Argument, Command, Flag } from "effect/cli";

import { expandHomePath } from "../os-jank.ts";
import { projectLocationFlags } from "./config.ts";
import {
  ThreadUsageError,
  jsonFlag,
  printJson,
  reportThreadErrors,
  withThreadTools,
  type ThreadTools,
} from "./thread.ts";
import { PRODUCT_SHORT_NAME } from "@t3tools/brand";

const CreatedProject = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  workspaceRoot: Schema.String,
  commitError: Schema.optional(Schema.String),
});

const absolutePath = Effect.fn("cli.project.absolutePath")(function* (value: string) {
  const path = yield* Path.Path;
  return path.resolve(yield* HostProcess.WorkingDirectory, yield* expandHomePath(value));
});

const createProject = Effect.fn("cli.project.create")(function* (
  tools: ThreadTools,
  input: { readonly title: string; readonly workspaceRoot?: string },
) {
  return yield* tools.call(
    "t3_project_create",
    {
      title: input.title,
      ...(input.workspaceRoot === undefined
        ? {}
        : { workspaceRoot: input.workspaceRoot, createWorkspaceRootIfMissing: true }),
    },
    CreatedProject,
  );
});

const reportCreated = Effect.fn("cli.project.reportCreated")(function* (
  project: typeof CreatedProject.Type,
  json: boolean,
) {
  if (json) return yield* printJson(project);
  yield* Console.log(
    `Created project ${project.id} (${project.title}) at ${project.workspaceRoot}.`,
  );
  if (project.commitError !== undefined) {
    yield* Console.error(`The first commit failed: ${project.commitError}`);
  }
});

export const projectNewCommand = Command.make("new", {
  ...projectLocationFlags,
  title: Argument.String("title").pipe(Argument.withDescription("Project title.")),
  path: Flag.String("path").pipe(
    Flag.withDescription(
      `Folder for the project; created when missing. Omit for a new git repository in ${PRODUCT_SHORT_NAME}'s projects folder.`,
    ),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    `Create a new project. Without --path, ${PRODUCT_SHORT_NAME} makes a git repository with a README and first commit.`,
  ),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.project.new")(function* (tools) {
        const workspaceRoot = Option.isSome(flags.path)
          ? yield* absolutePath(flags.path.value)
          : undefined;
        const project = yield* createProject(tools, {
          title: flags.title,
          ...(workspaceRoot === undefined ? {} : { workspaceRoot }),
        });
        yield* reportCreated(project, flags.json);
      }),
    ).pipe(reportThreadErrors),
  ),
);

export const projectCloneCommand = Command.make("clone", {
  ...projectLocationFlags,
  source: Argument.String("repository").pipe(
    Argument.withDescription("Remote URL, or owner/name on the source control host."),
  ),
  destination: Argument.String("destination").pipe(
    Argument.withDescription("New or empty folder to clone into."),
  ),
  title: Flag.String("title").pipe(
    Flag.withDescription("Project title. Defaults to the folder name."),
    Flag.optional,
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription("Clone a repository and add it as a project."),
  Command.withHandler((flags) =>
    withThreadTools(
      flags,
      Effect.fn("cli.project.clone")(function* (tools) {
        const path = yield* Path.Path;
        const destinationPath = yield* absolutePath(flags.destination);
        const isUrl = /^(?:[a-z][a-z0-9+.-]*:\/\/|git@)/i.test(flags.source);
        if (!isUrl && !/^[^/\s]+\/[^/\s]+$/.test(flags.source)) {
          return yield* new ThreadUsageError({
            detail: `'${flags.source}' is neither a remote URL nor owner/name.`,
          });
        }
        const cloned = yield* tools.call(
          "t3_project_clone",
          {
            destinationPath,
            ...(isUrl ? { remoteUrl: flags.source } : { repository: flags.source }),
          },
          SourceControlCloneRepositoryResult,
        );
        const project = yield* createProject(tools, {
          title: Option.getOrElse(flags.title, () => path.basename(cloned.cwd)),
          workspaceRoot: cloned.cwd,
        });
        yield* reportCreated(project, flags.json);
      }),
    ).pipe(reportThreadErrors),
  ),
);
