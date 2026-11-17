import type { KeybindingWhenNode } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";

import { commandLabel } from "../components/settings/KeybindingsSettings.logic";
import { Kbd } from "../components/ui/kbd";
import { formatShortcutLabel } from "../keybindings";
import { primaryServerKeybindingsAtom } from "../state/server";
import { useVimModeStore, VIM_LEADER_ENTRIES, VIM_SEQUENCES } from "./vimMode";

function mentionsVimNormal(node: KeybindingWhenNode | undefined): boolean {
  if (node === undefined) return false;
  switch (node.type) {
    case "identifier":
      return node.name === "vimNormal";
    case "not":
      return mentionsVimNormal(node.node);
    case "and":
    case "or":
      return mentionsVimNormal(node.left) || mentionsVimNormal(node.right);
  }
}

function KeyRow({ keyLabel, label }: { readonly keyLabel: string; readonly label: string }) {
  return (
    <li className="flex items-center gap-2">
      <Kbd variant="outline" className="min-w-6">
        {keyLabel}
      </Kbd>
      <span className="truncate text-muted-foreground">{label}</span>
    </li>
  );
}

function NormalKeys() {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const rows = keybindings
    .filter((binding) => mentionsVimNormal(binding.whenAst))
    .map((binding) => ({
      keyLabel: formatShortcutLabel(binding.shortcut),
      label: commandLabel(binding.command),
    }));
  return (
    <ul className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
      {VIM_SEQUENCES.map((sequence) => (
        <KeyRow key={sequence.keys} keyLabel={sequence.keys} label={sequence.label} />
      ))}
      {rows.map((row) => (
        <KeyRow key={`${row.keyLabel}:${row.label}`} keyLabel={row.keyLabel} label={row.label} />
      ))}
    </ul>
  );
}

function LeaderKeys() {
  return (
    <ul className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
      {VIM_LEADER_ENTRIES.map((entry) => (
        <KeyRow key={entry.key} keyLabel={entry.key} label={entry.label} />
      ))}
    </ul>
  );
}

/**
 * The which-key popup after the leader key, and the full key help (`;?`). It never takes
 * focus; vim mode's key listener closes it on the next key, Escape, or a timeout.
 */
export function VimModeOverlay() {
  const pending = useVimModeStore((state) => (state.enabled ? state.pending : null));
  if (pending === null || pending.kind === "sequence") return null;
  const help = pending.kind === "help";
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-4"
    >
      <div className="max-h-[70vh] w-full max-w-xl overflow-y-auto rounded-lg border border-border bg-popover p-3 text-popover-foreground text-xs shadow-lg">
        {help ? (
          <>
            <p className="mb-2 font-medium text-foreground">Vim mode: NORMAL keys</p>
            <NormalKeys />
            <p className="mt-3 mb-2 font-medium text-foreground">Leader ; then</p>
            <LeaderKeys />
            <p className="mt-3 text-muted-foreground">Press any key to close.</p>
          </>
        ) : (
          <>
            <p className="mb-2 font-medium text-foreground">Leader ;</p>
            <LeaderKeys />
          </>
        )}
      </div>
    </div>
  );
}

/** A small NORMAL/INSERT badge for the composer, shown only with vim mode on. */
export function VimModeIndicator() {
  const mode = useVimModeStore((state) => (state.enabled ? state.mode : null));
  if (mode === null) return null;
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute right-3 bottom-full mb-1 select-none rounded px-1 font-mono text-3xs text-muted-foreground/70 uppercase tracking-wide"
    >
      {mode === "normal" ? "Normal" : "Insert"}
    </span>
  );
}
