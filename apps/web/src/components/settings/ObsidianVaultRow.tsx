import type { ObsidianVaultMode } from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";

import { useObsidianFolderDetected } from "../../obsidianVault";
import { useProjects } from "../../state/entities";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import {
  useClearScopedSettings,
  useScopedSettings,
  useScopedSettingsMixed,
  useScopedSettingSource,
  useUpdateScopedSettings,
} from "./useScopedSettings";

const OBSIDIAN_VAULT_LABELS: Record<ObsidianVaultMode, string> = {
  auto: msg("Auto-detect"),
  on: msg("On", { $context: "setting state" }),
  off: msg("Off", { $context: "setting state" }),
};

function isObsidianVaultMode(value: string | null): value is ObsidianVaultMode {
  return value === "auto" || value === "on" || value === "off";
}

/** Per project: a switch marking the project as a vault, defaulting to `.obsidian` detection. */
function ProjectObsidianVaultRow() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { target } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const clearSettings = useClearScopedSettings();
  const mixed = useScopedSettingsMixed(["obsidianVault"]);
  const source = useScopedSettingSource(["obsidianVault"]);
  const project = useProjects().find(
    (candidate) =>
      candidate.id === target?.projectId && candidate.environmentId === target.environmentId,
  );
  const detected = useObsidianFolderDetected(
    project?.environmentId ?? null,
    project?.workspaceRoot ?? null,
  );
  const mode = settings.obsidianVault;
  const isVault = mode === "on" || (mode === "auto" && detected === true);
  const reason =
    mode === "auto"
      ? detected === null
        ? gt("Detected from a .obsidian folder at the project root.")
        : detected
          ? gt("On because the project root has a .obsidian folder.")
          : gt("Off because the project root has no .obsidian folder.")
      : source === "project"
        ? gt("Turned {mode} for this project.", { mode })
        : gt("Turned {mode} for every project on this environment.", { mode });

  return (
    <SettingsRow
      serverScoped
      settingKeys={["obsidianVault"]}
      mixed={mixed}
      {...searchableSetting("obsidian-vault")}
      description={gt(
        "Render this project's notes and agent replies as Obsidian does: wikilinks, embeds, callouts, tags, and properties. {reason}",
        { reason },
      )}
      resetAction={
        source === "project" ? (
          <SettingResetButton
            ariaLabel={gt("Obsidian vault")}
            tooltip={gt("Detect from the .obsidian folder")}
            onClick={() => clearSettings(["obsidianVault"])}
          />
        ) : null
      }
      control={
        <Switch
          aria-label={gt("This project is an Obsidian vault")}
          mixed={mixed}
          checked={mixed ? false : isVault}
          onCheckedChange={(checked) => updateSettings({ obsidianVault: checked ? "on" : "off" })}
        />
      }
    />
  );
}

function EnvironmentObsidianVaultRow() {
  const gt = useGT();
  const messages = useMessages();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["obsidianVault"]);

  return (
    <SettingsRow
      serverScoped
      settingKeys={["obsidianVault"]}
      mixed={mixed}
      {...searchableSetting("obsidian-vault")}
      description={gt(
        "Render Obsidian vaults' notes and agent replies as Obsidian does. Auto-detect turns it on for projects with a .obsidian folder. Each project can mark itself as a vault or not in its own settings.",
      )}
      resetAction={
        settings.obsidianVault !== "auto" ? (
          <SettingResetButton
            ariaLabel={gt("Obsidian vault")}
            tooltip={gt("Reset to auto-detect")}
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
          <SelectTrigger size="sm" aria-label={gt("Obsidian vault")}>
            <SelectValue>
              {(value: string | null) =>
                isObsidianVaultMode(value) ? messages(OBSIDIAN_VAULT_LABELS[value]) : gt("Mixed")
              }
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {(["auto", "on", "off"] as const).map((mode) => (
              <SelectItem key={mode} value={mode}>
                {messages(OBSIDIAN_VAULT_LABELS[mode])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

export function ObsidianVaultRow() {
  const { scope } = useSettingsScope();
  return scope.kind === "project" || scope.kind === "checkout" ? (
    <ProjectObsidianVaultRow />
  ) : (
    <EnvironmentObsidianVaultRow />
  );
}
