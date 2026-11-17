import { parse } from "yaml";

const LEADING_FRONTMATTER =
  /^﻿?---[ \t]*(?:\r\n|\r|\n)([\s\S]*?)(?:\r\n|\r|\n)?(?:---|\.\.\.)[ \t]*(?=\r\n|\r|\n|$)/;

export interface ObsidianProperty {
  readonly key: string;
  /** Strings, one per list item; scalars become a single entry. */
  readonly values: ReadonlyArray<string>;
  readonly list: boolean;
}

function scalarText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** The note's YAML properties, in written order, or null when it has none or they do not parse. */
export function parseObsidianProperties(markdown: string): ReadonlyArray<ObsidianProperty> | null {
  const block = LEADING_FRONTMATTER.exec(markdown)?.[1];
  if (block === undefined || block.trim() === "") return null;
  let parsed: unknown;
  try {
    parsed = parse(block);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  return Object.entries(parsed as Record<string, unknown>).map(([key, value]) =>
    Array.isArray(value)
      ? { key, values: value.map(scalarText), list: true }
      : { key, values: [scalarText(value)], list: false },
  );
}
