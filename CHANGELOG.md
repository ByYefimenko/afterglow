# Changelog

## 0.4.0

### Security
- Paths are normalized before the fence judges them: `src/ui/../api/x.ts`
  is no longer treated as inside a `src/ui` fence.
- Relative tool paths are placed against the working directory first.
- Symlinks are resolved: a write through a link inside the fence that lands
  outside it (or outside the repository) is refused.
- The fence fails closed: if its check throws while a fence is set, the
  call is refused instead of run.
- More shell writes are read: `>|`, `&>`, `&>>`, `unlink`, `shred`, `chmod`,
  `chown`, `dd of=`, `git rm|mv|restore|checkout --`.

### Fence
- Deny rules (`/fence src !.env*`, `/fence deny <path>`): neither read nor
  written; deny wins over allow. They also refuse `Read`, `Grep`, `Glob`,
  `LS` and plainly reading shell commands on a denied path.
- Glob patterns (`*`, `**`, `?`; slashless patterns match at any depth).
- `/fence why <path>`, `/fence allow`, `/fence help`, and a status that says
  what is and is not covered.
- Profiles: `frontend`, `backend`, `tests` fitted to the repository, with
  default secret deny rules; `/fence save <name>` for your own.
- Strict mode (`/fence strict on`) refuses shell commands afterglow cannot read.
- A fence stored by 0.3 (a folder list) is read as allow rules.

### Timeline
- A TIMELINE view: every call with its outcome, file-name search with a
  per-file summary, filters, and repeats folded `×N`.

### Loop detection
- Categories (repeated read/edit/test/error, failing command, blocked retry,
  cycle, repeated call), INFO/WARNING/CRITICAL, a time window, error
  fingerprints, per-agent detection and fewer false positives.
- Settings: `loopSensitivity`, `loopWindowMinutes`, `loopNudge` (off by
  default; never interrupts).

### Session intelligence
- Session reports from exact totals: `/afterglow report [json]`,
  `export <file>`, `history`, `compare`, and a REPORT view.
- Git correlation (`/afterglow git`): observed activity beside `git status`,
  with a baseline from the session start.

### Map, performance, reliability
- A marker on folders touched in the last minute; `mapIgnore` setting.
- The repository tree and the map layout are memoized; the flash check is
  O(1). A 50,000-file repository is no longer re-sorted every frame.
- Exact session totals survive the activity ring (now 300 calls); the
  "N blocked" count no longer undercounts in long sessions.
- `/clear` starts the session over (it fires no `session.start`).
- Call ids are unique even without a `tool_use_id`.
- Code split into pure modules: `paths`, `shell`, `fence`, `timeline`,
  `report`, `git`. 126 tests, up from 46.

## 0.3.0
- The in-app mod: repo map, activity, session line, task fence over edits
  and plain shell writes, loop signal.
