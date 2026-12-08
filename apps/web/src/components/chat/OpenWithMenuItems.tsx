import type { OpenWithApplication } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { AppWindowIcon, FolderSearchIcon } from "lucide-react";

import {
  choosePathOpenWith,
  forgetOpenWithApplications,
  openPathWith,
  openWithEntries,
  useDiscoveredOpenWithApplications,
  useRecentOpenWithApplications,
  type OpenWithEntry,
} from "../../openWith";
import {
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuSeparator,
} from "../ui/menu";
import { toastManager } from "../ui/toast";

function ApplicationIcon({ entry }: { entry: OpenWithEntry }) {
  return entry.iconDataUrl === null ? (
    <AppWindowIcon aria-hidden="true" className="text-muted-foreground" />
  ) : (
    <img alt="" aria-hidden="true" className="size-4" src={entry.iconDataUrl} />
  );
}

/** The local Open with section of the Open in menu: remembered apps, Launch Services apps, picker. */
export function OpenWithMenuItems({
  path,
  density,
}: {
  path: string;
  density: "touch" | "default";
}) {
  const gt = useGT();
  const recentApplications = useRecentOpenWithApplications();
  const discovered = useDiscoveredOpenWithApplications(path);
  const { recent, suggested } = openWithEntries(recentApplications, discovered);

  const reportFailure = (name: string | null) =>
    toastManager.add({
      type: "error",
      title:
        name === null
          ? gt("Could not open with the default application")
          : gt("Could not open with {application}", { application: name }),
    });
  const openWith = (application: OpenWithApplication | null) => {
    void openPathWith(path, application).then((opened) => {
      if (!opened) reportFailure(application?.name ?? null);
    });
  };

  const renderEntry = (entry: OpenWithEntry) => (
    <MenuItem density={density} key={entry.key} onClick={() => openWith(entry.application)}>
      <ApplicationIcon entry={entry} />
      <MenuItemLabel>{entry.name}</MenuItemLabel>
      {entry.isDefault && (
        <MenuItemDetail>{gt("Default", { $context: "the default app for a file" })}</MenuItemDetail>
      )}
    </MenuItem>
  );

  return (
    <>
      <MenuSeparator />
      <MenuGroup>
        <MenuGroupLabel>
          <T>Open with</T>
        </MenuGroupLabel>
        {recent.map(renderEntry)}
        {suggested.map(renderEntry)}
        {discovered.length === 0 && (
          <MenuItem density={density} onClick={() => openWith(null)}>
            <AppWindowIcon aria-hidden="true" className="text-muted-foreground" />
            <MenuItemLabel>
              <T>Default application</T>
            </MenuItemLabel>
          </MenuItem>
        )}
        <MenuItem
          density={density}
          onClick={() => {
            void choosePathOpenWith(path);
          }}
        >
          <FolderSearchIcon aria-hidden="true" className="text-muted-foreground" />
          <MenuItemLabel>
            <T>Choose application…</T>
          </MenuItemLabel>
        </MenuItem>
        {recent.length > 0 && (
          <MenuItem density={density} onClick={forgetOpenWithApplications}>
            <MenuItemLabel>
              <T>Clear recent applications</T>
            </MenuItemLabel>
          </MenuItem>
        )}
      </MenuGroup>
    </>
  );
}
