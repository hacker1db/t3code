import type { ObsidianVaultMode } from "@t3tools/contracts";

import { useObsidianFolderDetected } from "../../obsidianVault";
import { useProjects } from "../../state/entities";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { searchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const OBSIDIAN_VAULT_LABELS: Record<ObsidianVaultMode, string> = {
  auto: "Auto-detect",
  on: "On",
  off: "Off",
};

function isObsidianVaultMode(value: string | null): value is ObsidianVaultMode {
  return value === "auto" || value === "on" || value === "off";
}

export function ObsidianVaultRow() {
  const { scope, target } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["obsidianVault"]);
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const project = useProjects().find(
    (candidate) =>
      isProjectScope &&
      candidate.id === target?.projectId &&
      candidate.environmentId === target.environmentId,
  );
  const detected = useObsidianFolderDetected(
    project?.environmentId ?? null,
    project?.workspaceRoot ?? null,
  );
  const detection =
    detected === null ? "" : detected ? " A .obsidian folder was found." : " No .obsidian folder.";

  return (
    <SettingsRow
      serverScoped
      settingKeys={["obsidianVault"]}
      mixed={mixed}
      {...searchableSetting("obsidian-vault")}
      description={
        isProjectScope
          ? `Render this project's notes and agent replies as Obsidian does: wikilinks, embeds, callouts, tags, and properties. Auto-detect turns it on when the project root has a .obsidian folder.${detection}`
          : "Render Obsidian vaults' notes and agent replies as Obsidian does. Auto-detect turns it on for projects with a .obsidian folder. Projects can override it."
      }
      resetAction={
        !isProjectScope && settings.obsidianVault !== "auto" ? (
          <SettingResetButton
            label="Obsidian vault"
            tooltip="Reset to auto-detect"
            onClick={() => updateSettings({ obsidianVault: "auto" })}
          />
        ) : null
      }
      control={
        <Select
          value={mixed ? null : settings.obsidianVault}
          onValueChange={(value) => {
            if (isObsidianVaultMode(value)) updateSettings({ obsidianVault: value });
          }}
        >
          <SelectTrigger size="sm" aria-label="Obsidian vault">
            <SelectValue>
              {(value: string | null) =>
                isObsidianVaultMode(value) ? OBSIDIAN_VAULT_LABELS[value] : "Mixed"
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {(["auto", "on", "off"] as const).map((mode) => (
              <SelectItem key={mode} value={mode}>
                {OBSIDIAN_VAULT_LABELS[mode]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
