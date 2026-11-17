import type {
  IssueInvolvement,
  IssueListEntry,
  IssueListSort,
  IssueListState,
} from "@t3tools/contracts";

/**
 * What the search box asked for: free text plus the qualifiers the issue list understands, in
 * GitHub's spelling, so `label:bug is:closed assignee:@me` reads the same here as on GitHub.
 * A qualifier the list cannot apply stays in the text, where the tracker sees it quoted.
 */
export interface IssueQuery {
  readonly text: string;
  readonly labels: ReadonlyArray<string>;
  readonly assignee?: string;
  readonly state?: IssueListState;
  readonly involvement?: IssueInvolvement;
  readonly sort?: IssueListSort;
}

const TOKEN = /(-?)([a-z]+):("([^"]*)"|\S+)|("([^"]*)"|\S+)/giu;

function viewerQualifier(value: string): boolean {
  return value === "@me";
}

export function parseIssueQuery(raw: string): IssueQuery {
  const text: string[] = [];
  const labels: string[] = [];
  let assignee: string | undefined;
  let state: IssueListState | undefined;
  let involvement: IssueInvolvement | undefined;
  let sort: IssueListSort | undefined;
  for (const match of raw.matchAll(TOKEN)) {
    const [whole, negated, rawName, rawValue, quotedValue] = match;
    if (rawName === undefined || rawValue === undefined || negated === "-") {
      text.push(whole);
      continue;
    }
    const name = rawName.toLowerCase();
    const value = (quotedValue ?? rawValue).trim();
    const lower = value.toLowerCase();
    if (value.length === 0) {
      text.push(whole);
      continue;
    }
    if (name === "label") {
      for (const label of value.split(",")) if (label.trim()) labels.push(label.trim());
    } else if (name === "assignee" && viewerQualifier(lower)) {
      involvement = "assigned";
    } else if (name === "assignee") {
      assignee = value;
    } else if ((name === "author" || name === "creator") && viewerQualifier(lower)) {
      involvement = "authored";
    } else if (name === "mentions" && viewerQualifier(lower)) {
      involvement = "mentioned";
    } else if ((name === "is" || name === "state") && (lower === "open" || lower === "closed")) {
      state = lower;
    } else if (name === "state" && lower === "all") {
      state = "all";
    } else if (name === "sort" && (lower.startsWith("created") || lower.startsWith("updated"))) {
      sort = lower.startsWith("created") ? "created" : "updated";
    } else if (name === "is" && lower === "issue") {
      // Every row here is an issue already.
    } else {
      text.push(whole);
    }
  }
  return {
    text: text.join(" ").trim(),
    labels,
    ...(assignee === undefined ? {} : { assignee }),
    ...(state === undefined ? {} : { state }),
    ...(involvement === undefined ? {} : { involvement }),
    ...(sort === undefined ? {} : { sort }),
  };
}

export type IssueRelation = "assigned" | "created" | "mentioned" | "others";

const RELATION_LABELS: Record<IssueRelation, string> = {
  assigned: "Assigned",
  created: "Created",
  mentioned: "Mentioned",
  others: "Others",
};

/**
 * Splits one tracker's rows into the sections the pull-request page has: what is assigned to
 * the signed-in account, what it opened, and the rest. A listing narrowed to mentions is one
 * Mentioned section. Without a known account the rows stay one section.
 */
export function groupIssuesByRelation<Row extends IssueListEntry>(
  rows: ReadonlyArray<Row>,
  viewer: string | undefined,
  involvement: IssueInvolvement,
): ReadonlyArray<{ key: IssueRelation | "all"; label: string; rows: ReadonlyArray<Row> }> {
  if (involvement === "mentioned") {
    return [{ key: "mentioned", label: RELATION_LABELS.mentioned, rows }];
  }
  if (viewer === undefined) return [{ key: "all", label: "", rows }];
  const me = viewer.toLowerCase();
  const sections: Record<"assigned" | "created" | "others", Row[]> = {
    assigned: [],
    created: [],
    others: [],
  };
  for (const row of rows) {
    if (row.assignees.some((person) => person.login.toLowerCase() === me)) {
      sections.assigned.push(row);
    } else if (row.author?.login.toLowerCase() === me) {
      sections.created.push(row);
    } else {
      sections.others.push(row);
    }
  }
  return (["assigned", "created", "others"] as const)
    .filter((key) => sections[key].length > 0)
    .map((key) => ({ key, label: RELATION_LABELS[key], rows: sections[key] }));
}
