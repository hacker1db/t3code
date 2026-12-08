import type { EnvironmentId, SourceControlProviderAuth } from "@t3tools/contracts";
import {
  accountRoutingPreferences,
  pickRoutedAccount,
  readHostAccountRoutingSettings,
  type HostAccountRoutingSettings as RoutingSettings,
  type SourceControlDefinition,
} from "@t3tools/client-runtime/source-control-clients";
import { T, useGT, Var } from "gt-react";
import { XIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import {
  nextAccountMap,
  switchableHostAccounts,
  type SwitchableHostAccounts,
} from "./SourceControlAccountSettings.logic";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { SettingsSection } from "./settingsLayout";

/** Sentinel select value for "let routing decide"; logins never contain spaces. */
const AUTOMATIC = "automatic account";

type RoutingPatch = Partial<
  Pick<RoutingSettings, "ownerAccounts" | "repositoryAccounts" | "activeAccounts">
>;

function LoginSelect({
  value,
  logins,
  automaticLabel,
  ariaLabel,
  disabled,
  onChange,
}: {
  readonly value: string | null;
  readonly logins: ReadonlyArray<string>;
  readonly automaticLabel?: string;
  readonly ariaLabel: string;
  readonly disabled: boolean;
  readonly onChange: (login: string | null) => void;
}) {
  return (
    <div className="w-64 max-w-full">
      <Select
        value={value ?? AUTOMATIC}
        disabled={disabled}
        onValueChange={(next) => {
          if (typeof next === "string") onChange(next === AUTOMATIC ? null : next);
        }}
      >
        <SelectTrigger size="sm" aria-label={ariaLabel}>
          <SelectValue>
            {(selected: string) => (
              <span className="min-w-0 truncate font-mono text-2xs">
                {selected === AUTOMATIC ? automaticLabel : selected}
              </span>
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          {automaticLabel === undefined ? null : (
            <SelectItem value={AUTOMATIC}>
              <span className="truncate text-xs">{automaticLabel}</span>
            </SelectItem>
          )}
          {logins.map((login) => (
            <SelectItem key={login} value={login}>
              <span className="truncate font-mono text-2xs">{login}</span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

/** The project's repository on `host`, as routing keys name it, when it is one. */
function projectRepositoryOn(
  members: ReadonlyArray<Pick<SidebarProjectGroupMember, "environmentId" | "repositoryIdentity">>,
  environmentId: EnvironmentId,
  host: string,
): { readonly owner: string; readonly name: string } | null {
  for (const member of members) {
    if (member.environmentId !== environmentId) continue;
    const [keyHost, owner, name, ...rest] =
      member.repositoryIdentity?.canonicalKey.split("/") ?? [];
    if (keyHost === host && owner && name && rest.length === 0) return { owner, name };
  }
  return null;
}

/**
 * Which of the CLI's logins each repository uses, for a host that routes them: on the host, the
 * account pages spanning projects read as and owners mapped to an account; in a project's scope,
 * the project's own.
 */
export function HostAccountRoutingSettings({
  environmentId,
  definition,
  auth,
  mode,
  onSaved,
}: {
  readonly environmentId: EnvironmentId;
  readonly definition: SourceControlDefinition;
  readonly auth: SourceControlProviderAuth;
  readonly mode: "host" | "project";
  readonly onSaved: () => void;
}) {
  const gt = useGT();
  const scope = useOptionalSettingsScope();
  const routing = useEnvironmentSettings(environmentId, (settings) =>
    readHostAccountRoutingSettings(settings, definition.kind),
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: `save ${definition.label} account routing`,
  });
  const [saving, setSaving] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, { owner: string; login: string | null }>>({});
  const hosts = switchableHostAccounts(auth.accounts ?? [], routing);
  if (hosts.length === 0) return null;
  const { label } = definition;
  const projectScope =
    scope !== null && (scope.scope.kind === "project" || scope.scope.kind === "checkout")
      ? scope.scope
      : null;
  if (mode === "project" && projectScope === null) return null;

  const save = async (patch: RoutingPatch) => {
    setSaving(true);
    const result = await updateSettings({
      environmentId,
      input: { patch: { sourceControlHosts: { [definition.kind]: patch } } },
    });
    setSaving(false);
    if (result._tag === "Success") onSaved();
  };

  const projectRow = (entry: SwitchableHostAccounts) => {
    if (projectScope === null) return null;
    const repository = projectRepositoryOn(projectScope.members, environmentId, entry.host);
    if (repository === null) return null;
    const key = `${repository.owner}/${repository.name}`.toLowerCase();
    const chosen = routing.repositoryAccounts[entry.host]?.[key] ?? null;
    const routed =
      pickRoutedAccount(
        accountRoutingPreferences({ ...routing, repositoryAccounts: {} }, entry.host, repository),
        entry.logins,
      ) ?? null;
    return (
      <div key={entry.host} className="flex items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <span className="text-xs text-foreground">
            <T>Account for this project</T>
          </span>
          <p className="text-xs text-muted-foreground">
            <T>
              Pull requests, issues, checks and boards for <Var>{key}</Var> use this account.
            </T>
          </p>
        </div>
        <LoginSelect
          value={chosen !== null && entry.logins.includes(chosen) ? chosen : null}
          logins={entry.logins}
          automaticLabel={
            routed === null
              ? gt("Automatic", { $context: "account chosen by routing rules" })
              : gt("Automatic ({login})", { login: routed })
          }
          ariaLabel={gt("{label} account for {project}", { label, project: projectScope.label })}
          disabled={saving}
          onChange={(login) =>
            void save({
              repositoryAccounts: {
                ...routing.repositoryAccounts,
                [entry.host]: nextAccountMap(
                  routing.repositoryAccounts[entry.host] ?? {},
                  key,
                  login,
                ),
              },
            })
          }
        />
      </div>
    );
  };

  const ownerRows = (entry: SwitchableHostAccounts) => {
    const mapped = Object.entries(routing.ownerAccounts[entry.host] ?? {});
    const draft = drafts[entry.host] ?? { owner: "", login: null };
    const owner = draft.owner.trim().toLowerCase();
    const validOwner = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(owner);
    const saveOwner = (key: string, login: string | null) =>
      save({
        ownerAccounts: {
          ...routing.ownerAccounts,
          [entry.host]: nextAccountMap(routing.ownerAccounts[entry.host] ?? {}, key, login),
        },
      });
    return (
      <div className="grid gap-2">
        <div className="space-y-0.5">
          <span className="text-xs text-foreground">
            <T>Owner accounts</T>
          </span>
          <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
            <T>
              A repository uses its project&apos;s own choice, then the account mapped to its owner
              here, then a login named like its owner, then the default account above.
            </T>
          </p>
        </div>
        {mapped.map(([mappedOwner, login]) => (
          <div key={mappedOwner} className="flex items-center justify-between gap-3">
            <code className="min-w-0 truncate rounded bg-muted px-1 py-px text-2xs">
              {mappedOwner}
            </code>
            <div className="flex items-center gap-1">
              <LoginSelect
                value={entry.logins.includes(login) ? login : null}
                logins={entry.logins}
                ariaLabel={gt("{label} account for {owner}", { label, owner: mappedOwner })}
                disabled={saving}
                onChange={(next) => void saveOwner(mappedOwner, next)}
              />
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                disabled={saving}
                aria-label={gt("Remove the account for {owner}", { owner: mappedOwner })}
                onClick={() => void saveOwner(mappedOwner, null)}
              >
                <XIcon />
              </Button>
            </div>
          </div>
        ))}
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!validOwner || draft.login === null) return;
            void saveOwner(owner, draft.login).then(() =>
              setDrafts((current) => ({ ...current, [entry.host]: { owner: "", login: null } })),
            );
          }}
        >
          <Input
            aria-label={gt("Owner or organization")}
            placeholder={gt("Owner or organization")}
            value={draft.owner}
            disabled={saving}
            onChange={(event) =>
              setDrafts((current) => ({
                ...current,
                [entry.host]: { ...draft, owner: event.target.value },
              }))
            }
          />
          <LoginSelect
            value={draft.login}
            logins={entry.logins}
            automaticLabel={gt("Choose account")}
            ariaLabel={gt("Account for the new owner")}
            disabled={saving}
            onChange={(login) =>
              setDrafts((current) => ({ ...current, [entry.host]: { ...draft, login } }))
            }
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={saving || !validOwner || draft.login === null}
          >
            <T>Add</T>
          </Button>
        </form>
      </div>
    );
  };

  if (mode === "project") {
    const rows = hosts.flatMap((entry) => projectRow(entry) ?? []);
    return rows.length === 0 ? null : (
      <SettingsSection title={gt("{label} account", { label })}>
        <div className="grid gap-4 px-4 py-3">{rows}</div>
      </SettingsSection>
    );
  }

  return (
    <div className="grid gap-4">
      {hosts.map((entry) => (
        <div key={entry.host} className="grid gap-3">
          {hosts.length > 1 ? (
            <span className="text-xs font-medium text-foreground">{entry.host}</span>
          ) : null}
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <span className="text-xs text-foreground">
                <T>Active account</T>
              </span>
              <p className="max-w-2xl text-xs text-muted-foreground">
                <T>
                  The Pull requests and Issues pages read as this account. Switch it from their
                  header or the command palette.
                </T>
              </p>
            </div>
            <LoginSelect
              value={entry.active}
              logins={entry.logins}
              ariaLabel={gt("Active {label} account on {host}", { label, host: entry.host })}
              disabled={saving}
              onChange={(login) =>
                void save({
                  activeAccounts: nextAccountMap(routing.activeAccounts, entry.host, login),
                })
              }
            />
          </div>
          {ownerRows(entry)}
        </div>
      ))}
    </div>
  );
}

/** A project's own account for each host that routes them, shown only in a project's scope. */
export function ProjectHostAccountSection(props: {
  readonly environmentId: EnvironmentId;
  readonly definition: SourceControlDefinition;
  readonly auth: SourceControlProviderAuth;
  readonly onSaved: () => void;
}) {
  const scope = useOptionalSettingsScope();
  if (scope === null || (scope.scope.kind !== "project" && scope.scope.kind !== "checkout")) {
    return null;
  }
  return <HostAccountRoutingSettings {...props} mode="project" />;
}
