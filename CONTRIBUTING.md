# Contributing

Thanks for helping. afterglow is small on purpose; please keep it local,
dependency-free and honest about what it can and cannot see.

## Set up

You need Claude Code (the `claude` CLI). There is nothing to install.

```
claude plugin validate .   # the manifest and the hooks module, as the engine reads them
claude plugin test .       # every tests/*.test.ts(x), against the engine's own host
claude --plugin-dir .      # try it in a session
```

Type-checking: once Claude Code has loaded the mod from this folder it
writes its API declarations to `.claude-plugin/types/` (ignored by git), and
`npx -p typescript@5 tsc -p .` checks the whole project with the repo's
`tsconfig.json`.

## Layout

| File | |
| --- | --- |
| `hooks/register.tsx` | the only file that talks to the engine (`$`): events, commands, state |
| `hooks/paths.ts` | path normalization: every path is placed before it is judged |
| `hooks/shell.ts` | what a shell command plainly reads and writes |
| `hooks/fence.ts` | fence rules, precedence, profiles, symlink placement |
| `hooks/session.ts` | the event store: one record per tool call, exact totals |
| `hooks/loop.ts` | loop detection |
| `hooks/timeline.ts`, `report.ts`, `git.ts` | views over the event store |
| `hooks/map.ts`, `frame.ts` | layout, as pure functions of a snapshot |
| `hooks/view.tsx` | paints a frame |
| `types/index.d.ts` | every value kept in `$.state` |

## Rules of the house

- **Pure first.** Put logic in a pure module with tests; keep
  `register.tsx` thin. `$` may only be passed to functions declared at the
  top level of `register.tsx` (the engine checks this).
- **One event store.** New views read `session.activity`, `files` and
  `totals`. Do not add a second collection mechanism.
- **No network, no model calls, no new dependencies.**
- **Never overstate the fence.** If something is only detected after it
  ran, do not call it blocked. Update SECURITY.md with any new limitation.
- **Keep old state readable.** New fields on stored values are optional,
  and a value stored by an older version must still load (see
  `upgradeSession`, `rulesOf`).
- **Tests for every behaviour**, including the bypass a security fix closes.
  Do not weaken a test to make it pass.
- Keep the visual identity: the palette and glyphs in `tokens.ts`, nothing
  drawn past `bodyColumns`.

## Pull requests

Describe what changes for the user, how you tested it, and any limitation
it adds or removes. Add a line to CHANGELOG.md under "Unreleased".
