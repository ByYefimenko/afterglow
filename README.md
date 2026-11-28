# afterglow

**See where Claude works. Fence where it shouldn't.**

A Claude Code mod: a live map of your repository that lights up where Claude reads and edits, a fence that keeps changes inside the folders of the task, and a signal when Claude is going around in circles. Everything is drawn inside Claude Code: a panel beside the chat, a band above the prompt and a status line.

![afterglow inside Claude Code: the chat on the left; on the right the panel with the repo map, the fence around src/ui and tests/ui, a blocked edit and a loop signal](docs/screenshot.svg)

It only watches. It calls no model, sends nothing over the network and changes nothing unless you set a fence.

## Install

```
/plugin marketplace add ByYefimenko/afterglow
/plugin install afterglow@afterglow
```

Or, from a clone, for one session:

```
claude --plugin-dir path/to/afterglow
```

## Use

| | |
| --- | --- |
| `/afterglow` | open the panel |
| `/fence src/ui tests/ui` | keep changes inside these folders |
| `/fence off` | lift the fence |
| `/fence` | show the fence |

In the panel: `f` fences to the folders Claude has edited so far (or lifts the fence), `m` cycles the ink (mono, amber, green), `esc` closes it.

### The panel

- **MAP**: every folder of the repo as a row of dots, one per file (or per few files in a big folder). `○` read, `●` edited, `✕` blocked by the fence. A touched file flashes and settles. Folders outside the fence are drawn dim.
- **ACTIVITY**: the latest tool calls, with their target and how long they took.
- **SESSION**: context used, the estimated cost, the number of calls and the five-hour limit.

### The fence

With a fence set, `Edit`, `Write` and `NotebookEdit` on a file of the repository outside its folders are refused, and Claude is told why and how to ask you to widen it. So are shell commands that plainly write there: redirections (`>`, `>>`), `tee`, `sed -i` / `perl -i`, `rm`, `mv`, `cp`, `touch`, `mkdir`.

The fence is kept per repository and comes back in the next session until you lift it.

### The loop signal

When the same call keeps coming back, the header shows `↻ loop ×N`, the band above the prompt says which call, the repeated rows in ACTIVITY turn amber, and a toast says it once. It takes three reads of the same file, three failures of the same command, or five identical edits or test runs, within the last fifteen calls, and fades once Claude moves on.

## Limits

- **The fence is a seatbelt, not a sandbox.** A script, a build tool, `find -delete`, `git checkout` or anything a command does indirectly goes unseen. Reads are never fenced, and neither are files outside the repository.
- **The map needs git** for the whole repository: elsewhere it shows only the files Claude touches.
- The panel sits on the right in fullscreen mode; in a narrow terminal it opens inline, in compact form.
- The cost is Claude Code's own estimate, not your bill.

## Develop

```
claude plugin validate .
claude plugin test .
```

`hooks/register.tsx` wires the events; `frame.ts`, `map.ts`, `session.ts` and `loop.ts` are pure and tested directly; `view.tsx` paints.

[MIT](LICENSE)
