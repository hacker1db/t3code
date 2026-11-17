import { createFileRoute } from "@tanstack/react-router";

import { ProjectBoardsPage } from "../components/projectBoard/ProjectBoardsPage";
import { projectBoardsSearchFromUrl } from "../components/projectBoard/projectBoardsSearch.logic";

export const Route = createFileRoute("/_chat/project-boards")({
  validateSearch: projectBoardsSearchFromUrl,
  component: ProjectBoardsPage,
});
