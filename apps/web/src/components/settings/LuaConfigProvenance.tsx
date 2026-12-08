import type { LuaConfigSettingSource, ServerLuaConfig, ServerSettings } from "@t3tools/contracts";
import { FileCodeIcon, TriangleAlertIcon, Undo2Icon } from "lucide-react";
import { useGT } from "gt-react";

import { useOpenInPreferredEditor } from "../../editorPreferences";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useServerConfigs } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export interface LuaConfigRow {
  readonly key: keyof ServerSettings;
  readonly source: LuaConfigSettingSource;
  readonly location: ServerLuaConfig["locations"][string] | undefined;
}

function usePrimaryServerConfig() {
  const environmentId = usePrimaryEnvironmentId();
  const configs = useServerConfigs();
  return { environmentId, config: environmentId === null ? undefined : configs.get(environmentId) };
}

/** Where init.lua stands on a row's settings: the first of its keys that init.lua sets. */
export function useLuaConfigRow(
  settingKeys: readonly (keyof ServerSettings)[],
): LuaConfigRow | undefined {
  const lua = usePrimaryServerConfig().config?.luaConfig;
  if (lua === undefined) return undefined;
  for (const key of settingKeys) {
    const source = lua.settings[key];
    if (source !== undefined) {
      return { key, source, location: lua.locations[key] };
    }
  }
  return undefined;
}

function useOpenLuaLocation() {
  const { environmentId, config } = usePrimaryServerConfig();
  const open = useOpenInPreferredEditor(environmentId, config?.availableEditors ?? []);
  return (location: { readonly file: string; readonly line?: number | undefined }) =>
    void open(location.line === undefined ? location.file : `${location.file}:${location.line}`);
}

/** Pill beside a row's title: set by init.lua, changed here over it, or locked by it. */
export function LuaConfigBadge({ row }: { readonly row: LuaConfigRow }) {
  const gt = useGT();
  const openLocation = useOpenLuaLocation();
  const environmentId = usePrimaryEnvironmentId();
  const resetLuaOverrides = useAtomCommand(serverEnvironment.resetLuaOverrides, {
    reportFailure: true,
  });
  const where =
    row.location === undefined
      ? undefined
      : `${row.location.file}${row.location.line === undefined ? "" : `:${row.location.line}`}`;
  const label =
    row.source === "locked"
      ? gt("Locked by init.lua")
      : row.source === "overrides.lua"
        ? gt("Overrides init.lua")
        : gt("init.lua");
  const tooltip =
    row.source === "overrides.lua"
      ? gt("Changed here; init.lua sets a different value. Reset to use init.lua again.")
      : row.source === "locked"
        ? gt("init.lua locks this setting with zerobit.lock(); edit it there.")
        : gt("Set in init.lua. Changes made here are saved as overrides.");
  return (
    <span className="inline-flex items-center gap-1">
      <Tooltip>
        <TooltipTrigger
          render={
            <Badge
              variant={row.source === "overrides.lua" ? "warning" : "outline"}
              size="sm"
              data-lua-config-source={row.source}
            />
          }
        >
          {label}
        </TooltipTrigger>
        <TooltipPopup>{where === undefined ? tooltip : `${tooltip} (${where})`}</TooltipPopup>
      </Tooltip>
      {row.location !== undefined ? (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Open in editor")}
          title={gt("Open in editor")}
          onClick={() => row.location && openLocation(row.location)}
        >
          <FileCodeIcon />
        </Button>
      ) : null}
      {row.source === "overrides.lua" ? (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt("Reset to init.lua")}
          title={gt("Reset to init.lua")}
          onClick={() => {
            if (environmentId === null) return;
            void resetLuaOverrides({ environmentId, input: { keys: [row.key] } });
          }}
        >
          <Undo2Icon />
        </Button>
      ) : null}
    </span>
  );
}

/** Shown on every settings page while init.lua has errors or warnings. */
export function LuaConfigBanner() {
  const gt = useGT();
  const lua = usePrimaryServerConfig().config?.luaConfig;
  const openLocation = useOpenLuaLocation();
  if (lua === undefined || lua.diagnostics.length === 0) return null;
  const failed = lua.status === "error";
  const first = lua.diagnostics.find((diagnostic) => diagnostic.file !== undefined);
  return (
    <Alert variant={failed ? "error" : "warning"} data-testid="lua-config-banner">
      <TriangleAlertIcon />
      <AlertTitle>
        {failed
          ? gt("init.lua has errors; the last working config is still in use")
          : gt("init.lua loaded with warnings")}
      </AlertTitle>
      <AlertDescription>
        <ul className="space-y-1 font-mono text-xs">
          {lua.diagnostics.slice(0, 5).map((diagnostic) => (
            <li
              key={`${diagnostic.file ?? ""}:${diagnostic.line ?? ""}:${diagnostic.path ?? ""}:${diagnostic.message}`}
            >
              {diagnostic.file === undefined
                ? ""
                : `${diagnostic.file}${diagnostic.line === undefined ? "" : `:${diagnostic.line}`}: `}
              {diagnostic.path === undefined ? "" : `${diagnostic.path}: `}
              {diagnostic.message}
            </li>
          ))}
        </ul>
        {first?.file !== undefined ? (
          <Button
            className="mt-2"
            size="xs"
            variant="outline"
            onClick={() =>
              first.file &&
              openLocation(
                first.line === undefined
                  ? { file: first.file }
                  : { file: first.file, line: first.line },
              )
            }
          >
            {gt("Open in editor")}
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
