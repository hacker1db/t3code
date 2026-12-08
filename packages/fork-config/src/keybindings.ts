import type { KeybindingRule, ResolvedKeybindingRule } from "@t3tools/contracts";
import {
  compileResolvedKeybindingRule,
  compileResolvedKeybindingsConfig,
  DEFAULT_KEYBINDINGS,
  mergeWithDefaultKeybindings,
} from "@t3tools/shared/keybindings";
import * as Equal from "effect/Equal";

import type { KeybindingsSection } from "./sections.ts";

interface NormalizedSection {
  readonly mode: "merge" | "replace";
  readonly rules: ReadonlyArray<KeybindingRule>;
  readonly unbind: ReadonlyArray<{
    readonly key?: string;
    readonly command: string;
    readonly when?: string;
  }>;
}

function normalizeSection(section: KeybindingsSection): NormalizedSection {
  if (Array.isArray(section)) return { mode: "merge", rules: section, unbind: [] };
  const structured = section as Exclude<KeybindingsSection, ReadonlyArray<KeybindingRule>>;
  return {
    mode: structured.mode ?? "merge",
    rules: structured.rules ?? [],
    unbind: structured.unbind ?? [],
  };
}

const sameResolved = (a: ResolvedKeybindingRule, b: ResolvedKeybindingRule) =>
  Equal.equals(JSON.stringify(a), JSON.stringify(b));

/**
 * Resolves keybindings with init.lua on top of keybindings.json. In `merge` mode a command init.lua
 * binds replaces that command's bindings from the file and the defaults, as a keybindings.json
 * rule does; `unbind` then removes matches. `replace` uses init.lua's rules alone.
 */
export function resolveKeybindingsWithLua(
  fileRules: ReadonlyArray<KeybindingRule>,
  section: KeybindingsSection | undefined,
): ReadonlyArray<ResolvedKeybindingRule> {
  if (section === undefined) {
    return mergeWithDefaultKeybindings(compileResolvedKeybindingsConfig(fileRules));
  }
  const { mode, rules, unbind } = normalizeSection(section);
  if (mode === "replace") return compileResolvedKeybindingsConfig(rules);
  const luaCommands = new Set(rules.map((rule) => rule.command));
  const custom = [...fileRules.filter((rule) => !luaCommands.has(rule.command)), ...rules];
  const merged = mergeWithDefaultKeybindings(compileResolvedKeybindingsConfig(custom));
  if (unbind.length === 0) return merged;
  return merged.filter(
    (binding) =>
      !unbind.some((entry) => {
        if (entry.command !== binding.command) return false;
        if (entry.key === undefined) return true;
        const target = compileResolvedKeybindingRule({
          key: entry.key,
          command: binding.command,
          ...(entry.when === undefined ? {} : { when: entry.when }),
        });
        return target !== null && sameResolved(target, binding);
      }),
  );
}

const ruleIdentity = (rule: KeybindingRule) =>
  `${rule.key}\u0000${rule.command}\u0000${rule.when ?? ""}`;

/**
 * The fewest init.lua rules that resolve like a full keybindings.json: commands whose rules
 * match the defaults exactly are left to the defaults.
 */
export function sparseKeybindingRules(fileRules: ReadonlyArray<KeybindingRule>): KeybindingRule[] {
  const byCommand = new Map<string, KeybindingRule[]>();
  for (const rule of fileRules) {
    byCommand.set(rule.command, [...(byCommand.get(rule.command) ?? []), rule]);
  }
  const kept = new Set<string>();
  for (const [command, rules] of byCommand) {
    const defaults = DEFAULT_KEYBINDINGS.filter((rule) => rule.command === command);
    const same =
      defaults.length === rules.length &&
      rules.every((rule) => defaults.some((entry) => ruleIdentity(entry) === ruleIdentity(rule)));
    if (!same) kept.add(command);
  }
  return fileRules.filter((rule) => kept.has(rule.command));
}
