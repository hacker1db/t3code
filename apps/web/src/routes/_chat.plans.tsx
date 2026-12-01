import { createFileRoute } from "@tanstack/react-router";

import { PlansPage } from "../components/plans/PlansPage";
import { plansSearchFromUrl } from "../components/plans/plansSearch.logic";

export const Route = createFileRoute("/_chat/plans")({
  validateSearch: plansSearchFromUrl,
  component: PlansPage,
});
