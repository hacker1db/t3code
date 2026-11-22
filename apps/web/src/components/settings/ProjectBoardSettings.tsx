import { parseProjectBoardUrl } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const MAX_BOARDS = 20;

/**
 * GitHub Projects boards the Project boards page lists. Set on the environment, or on a project
 * to replace the environment's list there. Reading a board needs the `read:project` scope.
 */
export function ProjectBoardSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const scope = useOptionalSettingsScope();
  const boards = useScopedSettings((settings) => settings.projectBoards);
  const updateScopedSettings = useUpdateScopedSettings();
  const [draft, setDraft] = useState("");
  if (scope === null) return null;
  const isProjectScope = scope.scope.kind === "project" || scope.scope.kind === "checkout";
  const disabled = scope.connectedEnvironments.length === 0;
  const trimmed = draft.trim();
  const parsed = trimmed ? parseProjectBoardUrl(trimmed) : null;
  const duplicate = boards.some((url) => url.toLowerCase() === trimmed.toLowerCase());
  const error =
    trimmed === ""
      ? null
      : parsed === null
        ? gt("Use a GitHub project URL, like {example}.", {
            example: "https://github.com/users/<owner>/projects/<number>",
          })
        : duplicate
          ? gt("That board is already listed.")
          : null;
  const add = () => {
    if (!trimmed || error !== null || boards.length >= MAX_BOARDS) return;
    updateScopedSettings({ projectBoards: [...boards, trimmed] });
    setDraft("");
  };
  return (
    <SettingsSection title={gt("Project boards")}>
      <SettingsRow
        serverScoped
        settingKeys={["projectBoards"]}
        {...searchableSetting("project-boards")}
        title={gt("GitHub project boards")}
        description={
          isProjectScope
            ? gt(
                "Boards listed on the Project boards page for {project}, in place of the environment's.",
                { project: scope.scope.label },
              )
            : gt(
                "Boards listed on the Project boards page (Command palette → Open project boards). Reading them needs the read:project scope: run {command}.",
                { command: "gh auth refresh -s read:project" },
              )
        }
      >
        <div className="mt-3 flex flex-col gap-2 pb-2">
          {boards.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {boards.map((url) => (
                <li key={url} className="flex items-center gap-2 text-sm">
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-w-0 flex-1 truncate underline-offset-2 hover:underline"
                  >
                    {url}
                  </a>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    disabled={disabled}
                    aria-label={gt("Remove {url}", { url })}
                    onClick={() =>
                      updateScopedSettings({
                        projectBoards: boards.filter((entry) => entry !== url),
                      })
                    }
                  >
                    <XIcon />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              add();
            }}
          >
            <Input
              aria-label={gt("Project board URL")}
              placeholder="https://github.com/orgs/<owner>/projects/<number>"
              value={draft}
              disabled={disabled || boards.length >= MAX_BOARDS}
              aria-invalid={error !== null}
              onChange={(event) => setDraft(event.target.value)}
            />
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={disabled || trimmed === "" || error !== null}
            >
              <T>Add</T>
            </Button>
          </form>
          {error !== null ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
