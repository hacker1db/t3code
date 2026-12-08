import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-react";

import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { m } from "~/i18n/messages";
import { newProjectId } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useProjects, waitForProject } from "~/state/entities";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";
import { toastManager } from "../ui/toast";
import { PLANS_PROJECT_TITLE, samePath } from "./plans.logic";

/** The project rooted at the plan home on `environmentId`, and a way to add one. */
export function usePlansProject(environmentId: EnvironmentId, planHome: string | null) {
  const projects = useProjects();
  const plansProject =
    planHome === null
      ? null
      : (projects.find(
          (project) =>
            project.environmentId === environmentId &&
            project.archivedAt == null &&
            samePath(project.workspaceRoot, planHome),
        ) ?? null);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const handleNewThread = useNewThreadHandler();

  /** Opens a draft in the Plans project with the Plans view beside it; nothing is sent to an agent. */
  const openPlansProject = async (projectId: NonNullable<typeof plansProject>["id"]) => {
    const draft = await handleNewThread(scopeProjectRef(environmentId, projectId));
    if (draft === null) return;
    useRightPanelStore.getState().openPlans(scopeThreadRef(environmentId, draft.threadId), null);
  };

  const addPlansProject = async () => {
    if (planHome === null) return;
    if (plansProject !== null) {
      await openPlansProject(plansProject.id);
      return;
    }
    const projectId = newProjectId();
    const result = await createProject({
      environmentId,
      input: {
        projectId,
        title: PLANS_PROJECT_TITLE,
        workspaceRoot: planHome,
        createWorkspaceRootIfMissing: false,
        defaultModelSelection: null,
      },
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: m(msg("Could not add the Plans project")),
        description: error instanceof Error ? error.message : m(msg("An error occurred.")),
      });
      return;
    }
    await waitForProject(scopeProjectRef(environmentId, projectId));
    await openPlansProject(projectId);
  };

  return { plansProject, addPlansProject };
}
