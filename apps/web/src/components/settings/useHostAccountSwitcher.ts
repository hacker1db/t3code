import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type ServerSettings,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import {
  readHostAccountRoutingSettings,
  sourceControlClients,
} from "@t3tools/client-runtime/source-control-clients";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { sourceControlEnvironment } from "../../state/sourceControl";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  nextAccountMap,
  switchableHostAccounts,
  type SwitchableHostAccounts,
} from "./SourceControlAccountSettings.logic";

const NO_SETTINGS = Atom.make<ServerSettings | null>(null);

export interface SwitchableAccountHost extends SwitchableHostAccounts {
  readonly kind: string;
  readonly label: string;
}

/**
 * The hosts on `environmentId` whose CLI holds several logins, and a way to change which one the
 * Pull requests and Issues pages read as. Empty with one login per host, as before routing.
 */
export function useHostAccountSwitcher(environmentId: EnvironmentId | null) {
  const discovery = useEnvironmentQuery(
    environmentId === null
      ? null
      : sourceControlEnvironment.discovery({ environmentId, input: {} }),
  );
  const settings = useAtomValue(
    environmentId === null ? NO_SETTINGS : serverEnvironment.settingsValueAtom(environmentId),
  );
  // Older servers' settings may predate per-host settings altogether.
  const sourceControlHosts =
    settings?.sourceControlHosts ?? DEFAULT_SERVER_SETTINGS.sourceControlHosts;
  const canSwitch = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "switch source control account",
  });

  const hosts: ReadonlyArray<SwitchableAccountHost> = (
    discovery.data?.sourceControlProviders ?? []
  ).flatMap((item) => {
    const definition = sourceControlClients.find(item.kind);
    if (definition?.credentials?.accountRouting !== true || item.status !== "available") return [];
    const routing = readHostAccountRoutingSettings({ sourceControlHosts }, item.kind);
    return switchableHostAccounts(item.auth.accounts ?? [], routing).map((entry) => ({
      ...entry,
      kind: item.kind,
      label: definition.label,
    }));
  });

  const switchTo = async (entry: SwitchableAccountHost, login: string): Promise<boolean> => {
    if (environmentId === null) return false;
    const routing = readHostAccountRoutingSettings({ sourceControlHosts }, entry.kind);
    const result = await updateSettings({
      environmentId,
      input: {
        patch: {
          sourceControlHosts: {
            [entry.kind]: {
              activeAccounts: nextAccountMap(routing.activeAccounts, entry.host, login),
            },
          },
        },
      },
    });
    return result._tag === "Success";
  };

  return { hosts, canSwitch, switchTo };
}
