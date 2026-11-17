# Plans

The Plans view shows the plan library kept by the Plan Manager `plan` CLI. T3 Code
runs the CLI on the environment, so the view works for remote environments too, as
long as `plan` is on that machine's `PATH`. Without it, the view says the CLI was
not found.

## Open the Plans view

- From the right panel's **+** menu, choose **Plans**.
- From the command palette, run **Toggle Plans view**.
- Bind `plans.toggle` in **Settings → Keybindings**. It has no default shortcut.

Search matches titles, IDs, and tags. The status filter starts on **Active**.
Select a plan to read it. **Open in Plan Manager dashboard** starts the dashboard
with `plan serve`, or reuses one that is already running, and opens the plan in
the integrated browser. **Open file** opens the Markdown file in the file viewer.

The view is read-only. Change status, stage, or archive from the
[Plans page](#plans-page), or use the `plan` CLI or the dashboard; press refresh
to see the changes.

## Plans page

The Plans page shows the whole library full screen, like the Pull requests page.

- From the command palette, run **Open plans**.
- With vim mode on, press `;P`.
- Bind `plans.open` in **Settings → Keybindings**. It has no default shortcut.

Search matches titles, IDs, and tags, and takes qualifiers: `status:active`,
`status:all`, `stage:planning`, `stage:in-progress`, `tag:t3` (repeatable), and
`id:<prefix>`. A qualifier wins over the menu it overlaps. **Sort** orders by
recently updated, newest, title, or most checklist progress. **Filters** picks a
status (Active by default), a stage, and tags (a plan must have every chosen tag).
The grouping button groups rows by status, by stage, or not at all; each group
shows its count. **Views** saves the current search, filters, sort, and grouping
on this device under a name. Refresh reloads the library.

Each row shows the title, ID, status (when not grouped by status), stage, tags,
checklist progress (checked of total tasks), and when it was last updated.

Select a row to open the plan beside the list. It renders with the same Markdown
renderer as chat, including Obsidian links and embeds, and lists the plan's
headings for jumping between sections on wide windows. Its actions:

- **Status**: mark active or completed. On an archived plan, **Restore to active**.
- **Stage**: move to planning, awaiting plan review, in progress, or awaiting PR
  review. Plan Manager enforces its own workflow (for example, starting work needs
  an approved plan review) and its reason shows when it refuses.
- **Archive**: asks first, then marks the plan archived and moves its file into
  the library's `archive/` folder.
- **Start thread**: opens a new draft in a project, with a prompt that names the
  plan's title, ID, and file. The project the plan names (by folder, title, or
  workspace path) is listed first.
- **Open file** opens the plan in your preferred editor. **Open in Plan Manager**
  starts or reuses the dashboard with `plan serve` and opens the plan there.
  **Copy id** copies the plan ID.

### How changes are made

T3 Code never edits plan files itself. Status, stage, and archive run the `plan`
CLI (`plan status`, `plan stage`, `plan archive`) and only while the plan still
has the revision T3 Code last read. `plan stage` checks the revision itself
(`--if-revision`). `plan status` and `plan archive` have no such option, so
T3 Code reads the current revision with `plan show` just before and refuses if
it changed. If the plan changed in between, nothing is written: the page loads
the latest version and tells you to review it and try again.

These actions need file write access on the environment. Without it they are
turned off and the page says so.

## Plans as a project

When no project uses the plan library folder, the Plans view offers **Add Plans
as project**. It adds the library folder that `plan doctor` reports as a project
named "Plans" and opens a new draft with the Plans view beside it.

With the sidebar grouped by project, the Plans project lists its newest active
plans under its folder, plus **All plans**. Selecting one opens it in the Plans
view. Opening plans this way starts nothing: an agent runs only when you send a
message in that project.
