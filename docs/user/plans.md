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

The view is read-only. Change plans with the `plan` CLI or the dashboard; press
refresh to see the changes.

## Plans as a project

When no project uses the plan library folder, the Plans view offers **Add Plans
as project**. It adds the library folder that `plan doctor` reports as a project
named "Plans" and opens a new draft with the Plans view beside it.

With the sidebar grouped by project, the Plans project lists its newest active
plans under its folder, plus **All plans**. Selecting one opens it in the Plans
view. Opening plans this way starts nothing: an agent runs only when you send a
message in that project.
