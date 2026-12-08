import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon, UserRoundIcon } from "lucide-react";

import { useConnectedEnvironmentIds } from "../state/environments";
import { useHostAccountSwitcher } from "./settings/useHostAccountSwitcher";
import { Button } from "./ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "./ui/menu";

function EnvironmentHostAccountMenu({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { hosts, canSwitch, switchTo } = useHostAccountSwitcher(environmentId);
  const [first] = hosts;
  if (first === undefined) return null;
  const label =
    hosts.length === 1
      ? gt("{label} account: {login}", { label: first.label, login: first.active ?? "" })
      : gt("Switch account", { $context: "menu of source control logins" });
  return (
    <Menu>
      <MenuTrigger
        aria-label={label}
        title={label}
        disabled={!canSwitch}
        render={<Button variant="ghost-muted" size="sm" />}
        className="min-w-0 [-webkit-app-region:no-drag]"
      >
        <UserRoundIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="max-w-32 truncate">
          {hosts.length === 1
            ? first.active
            : gt("Accounts", { $context: "source control logins" })}
        </span>
        <ChevronDownIcon aria-hidden className="size-3 shrink-0 text-muted-foreground/70" />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom">
        {hosts.map((entry) => (
          <MenuGroup key={`${entry.kind}:${entry.host}`}>
            <MenuGroupLabel>
              {gt("{label} on {host}", { label: entry.label, host: entry.host })}
            </MenuGroupLabel>
            <MenuRadioGroup
              value={entry.active ?? ""}
              onValueChange={(login) => {
                if (typeof login === "string" && login !== entry.active) {
                  void switchTo(entry, login);
                }
              }}
            >
              {entry.logins.map((login) => (
                <MenuRadioItem key={login} value={login}>
                  <span className="truncate">{login}</span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuGroup>
        ))}
      </MenuPopup>
    </Menu>
  );
}

/**
 * Which login a page spanning projects reads as, on each connected server whose CLI holds several,
 * with a menu to switch. Renders nothing for one login per host.
 */
export function HostAccountMenu() {
  const environmentIds = useConnectedEnvironmentIds();
  return (
    <>
      {environmentIds.map((environmentId) => (
        <EnvironmentHostAccountMenu key={environmentId} environmentId={environmentId} />
      ))}
    </>
  );
}
