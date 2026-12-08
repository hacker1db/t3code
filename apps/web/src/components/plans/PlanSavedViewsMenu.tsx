import { T, useGT } from "gt-react";
import { BookmarkIcon, CheckIcon, ChevronDownIcon, PlusIcon } from "lucide-react";
import { useId, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { randomUUID } from "~/lib/utils";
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
import {
  EMPTY_PLAN_SAVED_VIEWS,
  PLAN_SAVED_VIEWS_KEY,
  PlanSavedViews,
  planListPreferences,
  sameListPreferences,
  type PlanListPreferences,
} from "./plansSearch.logic";

/** Named search, filter, sort and grouping combinations, kept on this device. */
export function PlanSavedViewsMenu({
  preferences,
  onApply,
}: {
  preferences: PlanListPreferences;
  onApply: (preferences: PlanListPreferences) => void;
}) {
  const gt = useGT();
  const [views, setViews] = useLocalStorage(
    PLAN_SAVED_VIEWS_KEY,
    EMPTY_PLAN_SAVED_VIEWS,
    PlanSavedViews,
  );
  const [editor, setEditor] = useState<{ id?: string; name: string } | null>(null);
  const inputId = useId();
  const current = views.find((view) =>
    sameListPreferences(planListPreferences(view.preferences), preferences),
  );
  const name = editor?.name.trim() ?? "";
  const duplicate = views.some(
    (view) => view.id !== editor?.id && view.name.toLowerCase() === name.toLowerCase(),
  );

  const save = () => {
    if (!editor || name.length === 0 || duplicate) return;
    const editingId = editor.id;
    setViews((existing) =>
      editingId
        ? existing.map((view) => (view.id === editingId ? { ...view, name } : view))
        : [...existing, { id: randomUUID(), name, preferences: planListPreferences(preferences) }],
    );
    setEditor(null);
  };

  return (
    <>
      <Menu>
        <MenuTrigger render={<Button variant="outline" />} aria-label={gt("Saved plan views")}>
          <BookmarkIcon aria-hidden className="size-4" />
          <span className="max-w-40 truncate">{current?.name ?? gt("Views")}</span>
          <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
        </MenuTrigger>
        <MenuPopup align="start">
          {views.map((view) => (
            <MenuItem key={view.id} onClick={() => onApply(planListPreferences(view.preferences))}>
              {current?.id === view.id ? <CheckIcon aria-hidden /> : <BookmarkIcon aria-hidden />}
              <MenuItemLabel>{view.name}</MenuItemLabel>
            </MenuItem>
          ))}
          {views.length > 0 ? <MenuSeparator /> : null}
          <MenuItem onClick={() => setEditor({ name: "" })}>
            <PlusIcon aria-hidden />
            <T>Save current view…</T>
          </MenuItem>
          {current ? (
            <>
              <MenuItem onClick={() => setEditor({ id: current.id, name: current.name })}>
                <T>Rename view…</T>
              </MenuItem>
              <MenuItem
                variant="destructive"
                onClick={() =>
                  setViews((existing) => existing.filter((view) => view.id !== current.id))
                }
              >
                <T>Delete view</T>
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
      <Dialog open={editor !== null} onOpenChange={(open) => (open ? undefined : setEditor(null))}>
        <DialogPopup>
          <form
            className="flex min-h-0 flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {editor?.id ? gt("Rename plan view") : gt("Save plan view")}
              </DialogTitle>
              <DialogDescription>
                <T>Saves the search, filters, sort and grouping on this device.</T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="flex flex-col gap-2">
                <Label htmlFor={inputId}>
                  <T>View name</T>
                </Label>
                <Input
                  id={inputId}
                  autoFocus
                  maxLength={80}
                  value={editor?.name ?? ""}
                  placeholder={gt("In progress for t3code")}
                  aria-invalid={duplicate}
                  onChange={(event) =>
                    setEditor((open) => (open ? { ...open, name: event.target.value } : null))
                  }
                />
                {duplicate ? (
                  <p className="text-sm text-destructive-foreground">
                    <T>A view has that name.</T>
                  </p>
                ) : null}
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={() => setEditor(null)}>
                <T>Cancel</T>
              </Button>
              <Button type="submit" disabled={name.length === 0 || duplicate}>
                <T>Save</T>
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </>
  );
}
