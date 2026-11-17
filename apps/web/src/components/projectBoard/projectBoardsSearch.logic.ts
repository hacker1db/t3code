import type { ProjectBoardsSearch } from "./ProjectBoardsPage";

const bounded = (value: unknown, max = 500): string | undefined => {
  const text = typeof value === "number" ? String(value) : value;
  return typeof text === "string" && text.trim() ? text.trim().slice(0, max) : undefined;
};

const positive = (value: unknown): number | undefined => {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number) && number > 0
    ? number
    : undefined;
};

// Every key is an own key, present or undefined: the router lays these over the parent route's
// unvalidated search, where a key left out would keep its raw value.
export const projectBoardsSearchFromUrl = (raw: Record<string, unknown>): ProjectBoardsSearch => ({
  board: bounded(raw.board),
  boardView: positive(raw.boardView),
  groupBy: bounded(raw.groupBy, 200),
  boardFilter: bounded(raw.boardFilter),
  boardLayout:
    raw.boardLayout === "columns" || raw.boardLayout === "list" ? raw.boardLayout : undefined,
  boardItem: bounded(raw.boardItem, 200),
});
