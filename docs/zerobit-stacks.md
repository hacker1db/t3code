# Stacked pull requests in Zerobit Code

Zerobit Code makes linked pull requests a GitHub-native stack whenever it can, using the official [`gh stack`](https://github.com/github/gh-stack) CLI extension. Where it cannot, it keeps the built-in stack: each pull request targets the branch of the one below it, and every description lists the whole stack.

## Turning it on

1. Install the extension on the machine that runs the Zerobit Code server: `gh extension install github/gh-stack`. Version 0.3.0 is the one this was built against.
2. Stacked pull requests are in preview and must be enabled per repository on GitHub. The server asks GitHub (`GET /repos/{owner}/{repo}/stacks`) and treats a 404 as "not enabled".
3. **Settings → Source control → Pull request stacks** (also per project, and on mobile under Source control):
   - **Automatic** (default): GitHub stacks where the extension is installed and the repository has stacks, otherwise the built-in chain.
   - **GitHub stacks (gh stack)**: try GitHub stacks even when GitHub would not confirm support; still falls back when the extension is missing or the repository has stacks turned off.
   - **Built-in chain**: never run `gh stack`.

The server setting key is `pullRequestStackBackend` (`"auto" | "gh-stack" | "builtin"`), with the same key under `projectSettingsOverrides`. Detection is cached for five minutes and the per-repository answer for one minute.

## What uses it

| Operation                                                             | GitHub stacks                                                                                                                                       | Built-in chain                                          |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Open a PR from a branch cut from another feature branch               | Base is chained, then the open layers are linked with `gh stack link`                                                                               | Base is chained, stack list written                     |
| `sync_pull_request_stack` (agents) and the merge reactor              | Retarget past merged layers, rewrite stack lists, then `gh stack link` the open layers                                                              | Retarget and rewrite only                               |
| "Link into stack…" in the PR menu, `pull_request_stack_link` (agents) | `gh stack link <PR URLs>` (retargets bases itself)                                                                                                  | Retarget bases, write stack lists                       |
| Merge in order                                                        | Existing **Merge stack** action and `pull_request_merge` with `stack: true`; they call GitHub's async stack merge, the same API as `gh stack merge` | Merge layers one at a time                              |
| Rebase after a lower layer changes                                    | Existing **Rebase stack** action, a server-side cascading rebase like `gh stack rebase` that never touches your checkout                            | Rebase hints with the exact `git rebase --onto` command |
| Unstack                                                               | **Unstack…** in the GitHub stack menu, `pull_request_stack_unstack` (agents): `gh stack unstack <n>`                                                | Edit the bases yourself                                 |

The server never runs `gh stack submit`, `sync`, `rebase`, `modify`, or `push`: those rewrite or push branches in a local checkout. Links pass PR URLs, so `gh stack link` never reads an argument as a branch to push.

`gh stack` runs as the GitHub account the repository routes to: its token goes in `GH_TOKEN` (or `GH_HOST` and `GH_ENTERPRISE_TOKEN` on GitHub Enterprise) and the repository in `GH_REPO`, never in argv.

## Limits

- Cross-fork stacks are not supported by GitHub; linking a PR from a fork, or from another repository than the project's, is refused.
- A failed `gh stack link` during a sync never fails the sync: the stack stays built-in and the reason is reported (`nativeStack.reason` in the sync result).
- Merging, rebasing, and unstacking need a GitHub stack; the built-in chain only links and lists.
