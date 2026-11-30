# Security

## What the fence is

afterglow's fence is a **guard on tool calls**, not filesystem isolation.
It helps keep an agent on task and out of files you name. It is not a
sandbox, and it does not contain a determined or compromised process.
For isolation, use Claude Code's sandboxing, a container or a VM.

## What is enforced, and when

Claude Code's `tool.call` hook runs **before** a tool executes and before
the permission prompt. When afterglow answers it with `{ deny }`, the tool
does not run and Claude receives the reason as an error.

| Refused before it runs | When |
| --- | --- |
| `Edit`, `Write`, `MultiEdit`, `NotebookEdit` | the file is outside the allow rules, or matches a deny rule |
| `Read`, `NotebookRead`, `Grep`, `Glob`, `LS` | the path itself matches a deny rule |
| `Bash` | the command plainly writes a fenced path, or plainly reads a denied one |
| `Bash` (strict mode) | the command uses a form afterglow cannot read |

Before a path is judged it is made absolute against the working
directory, normalized (`..` and `.` resolved), and resolved through
symbolic links (`$.fs.stat` with `resolve`; a file that does not exist yet
is placed by its nearest existing folder). A path is refused if either the
spelling or the resolved location is refused, and a write spelled inside
the repository that resolves outside it is refused while a fence is set.

Deny rules match case-insensitively, so `.ENV` on a case-insensitive disk
is caught by `.env*`. Allow rules match exactly, so an odd-cased spelling
of an allowed folder is refused (fails closed).

If the fence check throws or overruns its time budget while a fence is
set, the call is **refused**. (Before 0.4.0 it was let through.)

## Known limitations and bypasses

These are not bugs to be fixed one by one; they follow from guarding tool
calls by what they name.

- **Indirect writes.** Scripts, test runners, build tools, package
  managers, formatters, code generators, `git` operations and any program
  Claude starts can write anywhere afterglow does not see. `npm test`
  passes the fence; what it does is not checked.
- **Shell parsing is best effort.** afterglow reads common forms
  (redirections, `tee`, `sed -i`, `perl -i`, `rm`, `mv`, `cp`, `touch`,
  `mkdir`, `ln`, `install`, `unlink`, `shred`, `truncate`, `chmod`,
  `chown`, `dd of=`, `git rm|mv|restore|checkout --`, and readers like
  `cat`, `head`, `grep`). Variables, globs, command and process
  substitution, `eval`, `sh -c`, inline interpreter code (`python -c`,
  `node -e`), `xargs` and `find -exec/-delete` are not followed. Strict
  mode refuses those forms, but cannot know what an ordinary program does.
- **Reads.** Allow rules govern writes only. Deny rules stop reads by the
  tools listed above and by plainly reading commands, not by a program
  that opens the file itself, and not by a repository-wide `Grep` that
  names no path (ripgrep's `.gitignore` handling usually skips `.env`, but
  do not rely on it).
- **Outside the repository** nothing is governed, except a write that
  resolves there through a symlink.
- **Hard links** and bind mounts are not detected.
- **Other plugins.** Managed-settings hooks run first. A plugin loaded
  beneath afterglow sees a call after afterglow judged it and could change
  it. MCP servers that write files through their own tools are not
  governed unless their tool input names a `file_path`.
- **Races.** A path is resolved when the call is judged; a symlink swapped
  between the check and the write is not caught.
- **Windows paths** are not specially handled.

## Privacy

afterglow makes no network requests and calls no model. It runs `git
ls-files` and `git status` locally. It keeps, in Claude Code's plugin
storage on your machine: the fence and saved profiles per repository, the
ink mode, and a bounded history of session reports per repository
(`historySize`, default 20; 0 keeps none). Reports hold file paths,
command summaries and the first line of failed commands' errors; they
never hold file contents. `/afterglow export` writes a report only where
you tell it to.

## Reporting a vulnerability

Please report security issues privately through GitHub's "Report a
vulnerability" on the repository's Security tab, rather than in a public
issue. Include the afterglow and Claude Code versions and a command or tool
call that reproduces it.
