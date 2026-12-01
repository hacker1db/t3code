import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { UserRoundIcon } from "lucide-react";

import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
} from "./CommandPalette.logic";
import {
  useHostAccountSwitcher,
  type SwitchableAccountHost,
} from "./settings/useHostAccountSwitcher";

/** Submenu groups carry this prefix so the palette can rebuild an open one from fresh items. */
export const ACCOUNT_SWITCH_GROUP_PREFIX = "account-switch:";

/**
 * "Switch GitHub account" for each host whose CLI holds several logins on `environmentId`. Its
 * logins are searchable from the root, so typing one switches to it directly.
 */
export function useCommandPaletteAccountItems(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const { hosts, canSwitch, switchTo } = useHostAccountSwitcher(environmentId);
  const multipleHosts = new Set(hosts.map((entry) => entry.label)).size < hosts.length;

  const loginItem = (entry: SwitchableAccountHost, login: string): CommandPaletteActionItem => ({
    kind: "action",
    value: `account:${entry.kind}:${entry.host}:${login}`,
    searchTerms: [login, entry.label, entry.host, "account", "switch account"],
    title: gt("Use {label} account {login}", { label: entry.label, login }),
    description: multipleHosts ? entry.host : undefined,
    icon: <UserRoundIcon className={ITEM_ICON_CLASS} />,
    disabled: !canSwitch,
    titleTrailingContent:
      entry.active === login ? (
        <span className="text-xs text-muted-foreground/70">
          <T context="the account in use now">Current</T>
        </span>
      ) : undefined,
    run: async () => {
      if (entry.active !== login) await switchTo(entry, login);
    },
  });

  const switchItems: ReadonlyArray<CommandPaletteSubmenuItem> = hosts.map((entry) => {
    const title = gt("Switch {label} account", { label: entry.label });
    return {
      kind: "submenu",
      value: `action:switch-account:${entry.kind}:${entry.host}`,
      searchTerms: ["switch account", "account", entry.label, entry.host, ...entry.logins],
      title,
      description: multipleHosts ? entry.host : (entry.active ?? undefined),
      icon: <UserRoundIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <UserRoundIcon className={ADDON_ICON_CLASS} />,
      groups: [
        {
          value: `${ACCOUNT_SWITCH_GROUP_PREFIX}${entry.kind}:${entry.host}`,
          label: title,
          items: entry.logins.map((login) => loginItem(entry, login)),
        },
      ],
    };
  });

  return switchItems;
}
