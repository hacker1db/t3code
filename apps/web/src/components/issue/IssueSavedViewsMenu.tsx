import { BookmarkIcon, CheckIcon, ChevronDownIcon, PlusIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import { useId, useState } from "react";
import {
  PULL_REQUEST_VIEW_NAME_MAX_LENGTH,
  PullRequestSavedViewIdentity,
  pullRequestViewNameError,
} from "@t3tools/client-runtime/pull-request-saved-views";

import { getLocalStorageItem, useLocalStorage } from "../../hooks/useLocalStorage";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import {
  issueListPreferences,
  IssueListPreferencesSchema,
  type IssueListPreferences,
} from "./issueListPreferences";

const ISSUE_SAVED_VIEWS_KEY = "t3.issues.savedViews";

const IssueSavedViews = Schema.Array(
  Schema.Struct({
    ...PullRequestSavedViewIdentity.fields,
    preferences: IssueListPreferencesSchema,
  }),
);
type IssueSavedView = (typeof IssueSavedViews.Type)[number];
const EMPTY_ISSUE_SAVED_VIEWS: typeof IssueSavedViews.Type = [];

function viewKey(preferences: Parameters<typeof issueListPreferences>[0]): string {
  const normalized = issueListPreferences(preferences);
  return JSON.stringify({ ...normalized, label: normalized.label?.toSorted() });
}

/**
 * Named searches over the issue list, kept on this device like the pull-request page's views:
 * the search text, its qualifiers, filters and sort, never the open issue.
 */
export function IssueSavedViewsMenu({
  preferences,
  onApply,
}: {
  preferences: IssueListPreferences;
  onApply: (preferences: IssueListPreferences) => void;
}) {
  const [views, setViews] = useLocalStorage(
    ISSUE_SAVED_VIEWS_KEY,
    EMPTY_ISSUE_SAVED_VIEWS,
    IssueSavedViews,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ id?: string; name: string } | null>(null);
  const inputId = useId();
  const errorId = useId();
  const currentKey = viewKey(preferences);
  const selectedView =
    views.find((view) => view.id === selectedId) ??
    views.find((view) => viewKey(view.preferences) === currentKey);
  if (selectedView && selectedId !== selectedView.id) setSelectedId(selectedView.id);
  const modified = selectedView !== undefined && viewKey(selectedView.preferences) !== currentKey;
  const nameError = editor ? pullRequestViewNameError(editor.name, views, editor.id) : null;

  function persist(
    update: (current: ReadonlyArray<IssueSavedView>) => ReadonlyArray<IssueSavedView>,
  ) {
    let written: ReadonlyArray<IssueSavedView> | undefined;
    setViews((current) => {
      written = update(current);
      return written;
    });
    try {
      if (
        written &&
        JSON.stringify(getLocalStorageItem(ISSUE_SAVED_VIEWS_KEY, IssueSavedViews)) ===
          JSON.stringify(written)
      ) {
        return true;
      }
    } catch {
      // A browser policy can deny reads as well as writes.
    }
    toastManager.add({
      type: "error",
      title: "Could not save issue views",
      description:
        "Local storage is unavailable or full. Try again after freeing space or allowing storage.",
    });
    return false;
  }

  function saveName() {
    if (!editor || nameError) return;
    const id = editor.id ?? randomUUID();
    const name = editor.name.trim();
    const editingId = editor.id;
    const saved = persist((current) =>
      editingId
        ? current.map((view) => (view.id === editingId ? { ...view, name } : view))
        : [...current, { id, name, preferences: issueListPreferences(preferences) }],
    );
    if (!saved) return;
    setSelectedId(id);
    setEditor(null);
  }

  return (
    <>
      <Menu>
        <MenuTrigger render={<Button variant="outline" />} aria-label="Saved issue views">
          <BookmarkIcon aria-hidden className="size-4" />
          <span className="max-w-40 truncate">{selectedView?.name ?? "Views"}</span>
          {modified ? <span aria-label="Modified view">*</span> : null}
          <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
        </MenuTrigger>
        <MenuPopup align="start">
          {views.map((view) => (
            <MenuItem
              key={view.id}
              onClick={() => {
                setSelectedId(view.id);
                onApply(issueListPreferences(view.preferences));
              }}
            >
              {selectedView?.id === view.id && !modified ? (
                <CheckIcon aria-hidden />
              ) : (
                <BookmarkIcon aria-hidden />
              )}
              <MenuItemLabel>{view.name}</MenuItemLabel>
            </MenuItem>
          ))}
          {views.length > 0 ? <MenuSeparator /> : null}
          <MenuItem
            onClick={() =>
              setEditor({ name: preferences.who === "assigned" ? "Assigned to me" : "" })
            }
          >
            <PlusIcon aria-hidden />
            Save current view…
          </MenuItem>
          {selectedView ? (
            <>
              {modified ? (
                <MenuItem
                  onClick={() =>
                    persist((current) =>
                      current.map((view) =>
                        view.id === selectedView.id
                          ? { ...view, preferences: issueListPreferences(preferences) }
                          : view,
                      ),
                    )
                  }
                >
                  Update saved view
                </MenuItem>
              ) : null}
              <MenuItem onClick={() => setEditor({ id: selectedView.id, name: selectedView.name })}>
                Rename view…
              </MenuItem>
              <MenuItem
                variant="destructive"
                onClick={() => {
                  if (persist((current) => current.filter((view) => view.id !== selectedView.id)))
                    setSelectedId(null);
                }}
              >
                Delete view
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      <Dialog
        open={editor !== null}
        onOpenChange={(open) => {
          if (!open) setEditor(null);
        }}
      >
        <DialogPopup>
          <form
            className="flex min-h-0 flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              saveName();
            }}
          >
            <DialogHeader>
              <DialogTitle>{editor?.id ? "Rename issue view" : "Save issue view"}</DialogTitle>
              <DialogDescription>
                Save your search, filters, and sort order on this device.
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="flex flex-col gap-2">
                <Label htmlFor={inputId}>View name</Label>
                <Input
                  id={inputId}
                  autoFocus
                  value={editor?.name ?? ""}
                  maxLength={PULL_REQUEST_VIEW_NAME_MAX_LENGTH}
                  placeholder="Bugs assigned to me"
                  aria-invalid={Boolean(editor?.name && nameError)}
                  aria-describedby={nameError && editor?.name ? errorId : undefined}
                  onChange={(event) =>
                    setEditor((current) =>
                      current ? { ...current, name: event.target.value } : null,
                    )
                  }
                />
                {nameError && editor?.name ? (
                  <p id={errorId} className="text-sm text-destructive-foreground">
                    {nameError}
                  </p>
                ) : null}
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={() => setEditor(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={nameError !== null}>
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </>
  );
}
