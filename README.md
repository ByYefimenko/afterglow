# afterglow

**See where Claude works. Fence where it shouldn't. Know when it's stuck.**

afterglow is a Claude Code mod that draws inside Claude Code itself: a live
map of your repository that lights up where Claude reads and edits, a
timeline of every tool call, a task fence that refuses edits outside the
paths you choose, and a signal when Claude starts going around in circles.

![afterglow inside Claude Code: the chat on the left; on the right the panel with the repo map, the fence around src/ui and tests/ui, a blocked edit and a loop signal](docs/screenshot.svg)

- **Visibility.** Every read, edit, shell command, error and refusal, on a
  map of the repo and in a searchable timeline.
- **Boundaries.** `/fence src/ui tests/ui !.env*` and Claude's edits
  elsewhere are refused *before they run*, with a reason Claude can act on.
- **Early warning.** Repeated reads, edits, failing tests, identical errors
  and A→B→A→B cycles, graded INFO / WARNING / CRITICAL.
- **Local and private.** No model calls, no network requests. The only
  process it runs is `git` (`ls-files`, `status`) on your machine.

## Install

```
/plugin marketplace add ByYefimenko/afterglow
/plugin install afterglow@afterglow
```

Or, from a clone, for one session:

```
claude --plugin-dir path/to/afterglow
```

Then type `/afterglow` to open the panel.

## The panel

`v` switches between three views; `esc` closes the panel.

**MAP**: every folder of the repo as a row of dots, one per file (or per few
files in a big folder). `○` read, `●` edited, `✕` refused by the fence. A
touched file flashes and settles; a `›` marks folders touched in the last
minute; folders outside the fence are dim. Below it, ACTIVITY (the latest
calls) and SESSION (context, Claude Code's cost estimate, calls, five-hour
limit). `f` fences to the folders edited so far, `m` cycles the ink.

**TIMELINE**: every call in order, with its outcome. This is real output of
the pane's layout code for a sample session (a row and the blank rows
trimmed to fit here):

```
AFTERGLOW  ● WORKING                                                 00:10:00
FENCE  src/ui · tests/ui · !.env*                                 ✕ 1 blocked
── TIMELINE · all · 9 calls ──────────────────────────────────────────────────
 find: a file name, e.g. Button.tsx
 11:58:00 ✓ Read    src/ui/Button.tsx                                    0.0s
 11:58:14 ✓ Edit    src/ui/Button.tsx                                    0.3s
 11:58:21 ! Bash    npm test -- ui · FAIL tests/ui/Button.test.tsx      error
 11:58:28 ✓ Edit    src/ui/Button.tsx                                    0.3s
 11:58:35 ! Bash    npm test -- ui · FAIL tests/ui/Button.test.tsx      error
 11:58:42 ✕ Edit    src/api/client.ts                                 ✕ fence
 11:58:56 ✓ Grep    variant                                        ×2    0.2s
──────────────────────────────────────────────────────────────────────────────
 c filter: all · v report · b map · esc
```

Type in `find` to search by file name (it also shows that file's reads,
edits and refusals for the whole session). `c` cycles the filter: all,
reads, edits, shell, errors, blocked. Identical consecutive calls fold into
one row `×N`.

**REPORT**: the session report so far (below). `g` sets it beside `git status`.

A narrow terminal opens the panel inline in a compact form; the band above
the prompt and the status line show the current call, the fence and any loop.

## The fence

```
/fence src/ui tests/ui        writes only in these paths
/fence src !src/legacy !.env*  !path denies: never read or written (deny wins)
/fence allow docs              add a path · /fence deny secrets/** add a denied one
/fence why src/api/client.ts   which rule decides, for a write and for a read
/fence profile frontend        frontend · backend · tests, fitted to this repo
/fence save mytask             keep this fence as a profile for the repo
/fence strict on               also refuse shell commands afterglow can't read
/fence off                     lift it · /fence shows it · /fence help
```

Patterns: `src/ui` is that path and everything below it; `*` matches within
a name, `**` across folders, `?` one character; a pattern with no `/`
(`.env*`, `*.pem`) matches a name at any depth.

**Precedence, in order:** a path outside the repository is not governed →
a matching *deny* rule refuses (reads and writes) → reads are allowed →
with *allow* rules, a write must match one.

**What is refused before it runs:** `Edit`, `Write`, `MultiEdit`,
`NotebookEdit` on a fenced path; Bash commands that plainly write one
(redirections, `tee`, `sed -i`, `rm`, `mv`, `cp`, `touch`, `mkdir`, `chmod`,
`dd of=`, `git rm|mv|restore|checkout --`, …); and, for deny rules, `Read`,
`Grep`, `Glob`, `LS` on a denied path and commands like `cat .env`. Paths
are normalized (`src/ui/../api` is `src/api`) and resolved through symlinks
before they are judged. If the check itself fails while a fence is set, the
call is refused.

**The fence is a seatbelt, not a sandbox.** It reads what a tool call
*names*. A script, a test runner, a build tool or `python -c` can write
anywhere, and afterglow does not see it. Strict mode refuses the shell
forms it cannot read (substitutions, `eval`, `sh -c`, inline interpreter
code, `xargs`, `find -delete`, globs in write targets, `git reset`, …), but
not what an ordinary program does once it runs. Read [SECURITY.md](SECURITY.md)
before you rely on it.

The fence is kept per repository and comes back in the next session until
you lift it.

## The loop signal

afterglow watches the latest calls of each agent (the main loop and each
subagent apart) within a time window (10 minutes by default) and names what
repeats:

| Category | What it means |
| --- | --- |
| repeated-read | the same file read again with no edit of it between |
| repeated-edit | the same file edited again and again, with no passing test |
| repeated-test | the same test command failing (the same way, or not) |
| repeated-error | the same error text from different calls |
| failing-command | the same shell command failing again and again |
| blocked-retry | calls the fence keeps refusing |
| cycle | a short sequence (A B A B A B) repeating, with failures in it |
| repeated-call | any other call (MCP, web) repeated with the same target |

Each is INFO, WARNING or CRITICAL by its count; the header, the band and a
toast say which, once per level. Errors match by a fingerprint of their text
with numbers, paths and ids taken out. Re-reading a file after editing it,
or re-running tests with edits between, is not a loop.

It only warns. With `loopNudge` on (off by default), a CRITICAL loop also
adds a short note to the tool result Claude reads. Nothing is ever refused
or interrupted because of a loop.

## Session reports and git

```
/afterglow report            this session so far, Markdown (report json for JSON)
/afterglow export notes.md   write it to a file (.md or .json)
/afterglow history           past sessions in this repository
/afterglow compare           the last session against this one
/afterglow git               observed activity beside git status
```

A report covers activity (calls by kind, files read, edited and created,
lines added and removed as Edit and Write reported them), loop warnings,
test runs and failed commands, what the fence checked and refused, and the
busiest files and folders. Counts are exact for the calls afterglow observed
while it was loaded; cost and context are Claude Code's estimates and are
marked so. A report is kept when a session ends (`historySize`, default 20).

`/afterglow git` compares a `git status` taken when the session started with
one taken now, and sorts changed files into: changed with an observed edit;
edited but with no change in git now; **changed with no edit observed (a
command, you, or another tool)**; already changed before the session;
created; deleted; outside the fence. It reports repository state beside
what was observed. It never claims who made a change.

## Settings

In `/config` (or `pluginConfigs.afterglow.options` in settings):

| Option | Default | |
| --- | --- | --- |
| `loopSensitivity` | `normal` | `low` waits for more repeats, `high` speaks sooner |
| `loopWindowMinutes` | `10` | only repeats this recent count |
| `loopNudge` | `false` | a CRITICAL loop adds a note to Claude's tool result |
| `historySize` | `20` | session reports kept per repository (0 for none) |
| `mapIgnore` | `""` | folders the map leaves out, e.g. `vendor dist` |

## How it works

afterglow is one hooks module loaded by Claude Code's plugin engine. It
hooks `tool.call`, which runs before the tool (and before the permission
prompt): it records the call, judges it against the fence, and either
refuses it or lets it run and records the outcome. Every call becomes one
event in one store. The map, ACTIVITY, the timeline, the loop signal and
the report all read that store. Rendering is a pure function of a snapshot;
a frame loop of at most 30 fps blits the map's flashes and stops itself when
nothing moves.

## Limits

- **The fence is not isolation.** See above and [SECURITY.md](SECURITY.md).
- Only tool calls Claude Code dispatches are observed. What an MCP server or
  a command does on its own is not.
- Counts start when afterglow loads; the activity list keeps the latest 300
  calls (totals and per-file counts cover the whole session).
- **The map needs git** for the whole repository: elsewhere it shows only the
  files Claude touches.
- The panel sits on the right in fullscreen mode; in a narrow terminal it
  opens inline, in compact form.
- Paths are POSIX; Windows paths are not specially handled.

## Develop

```
claude plugin validate .
claude plugin test .
```

`hooks/register.tsx` wires the events. Everything else is pure and tested
directly: `paths.ts` (normalization), `shell.ts` (reading commands),
`fence.ts` (rules), `session.ts` (the event store), `loop.ts`, `timeline.ts`,
`report.ts`, `git.ts`, `map.ts` and `frame.ts` (layout); `view.tsx` paints.
See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md).

[MIT](LICENSE)
