<!-- fit:begin -->
## FIT tickets

Tickets are Markdown files under `fit/open/`, `fit/in_progress/`, `fit/backlog/`,
and `fit/closed/`. Directory = status; filename = `NN-short-name.md` (priority
`00` to `99`; unique short-name identity across the board).

Mode: absent `fit/STRICT` = Basic; quoted spec version = Strict. Read
[AGENT_SPEC.md](AGENT_SPEC.md) before working a Strict board.

Tools: `fit_board` (`init`, `list`, `check`, `cleanup`) and `fit_ticket` (`show`,
`new`, `new_batch`, `update`, `move`, `archive`, `restore`).

Workflow: use `fit_board list` for exact ids, `fit_ticket show` before mutations,
and pass `expectedRevision` to update/move/archive. At most one ticket may be in
`in_progress` per checkout. Body: 1-3 sentence summary, then `###` sections.
Close with `fit_ticket move`; use `fit_ticket archive`/`restore` for archived records.

Guardrails: prefer these tools over direct manipulation; do not read ticket files
unless needed; never guess or fuzzy-match ids; re-read if a ticket changed.
<!-- fit:end -->

## Committing

Always commit with `./commit.sh` (passing normal `git commit` arguments, e.g.
`./commit.sh -a -m "message"`) instead of running `git commit` directly. The
script temporarily sets the commit identity to
`Sloppy McSlopperson <thesloppyslopperson@gmail.com>` and restores the repo's
configured `user.name`/`user.email` afterwards, even if the commit fails.

## Plugin monorepo

This repository is the canonical home for the Pi plugins made here. Bundled
plugins live under `plugins/<name>` and are independent Pi packages with their
own `package.json`, lockfile, tests, and README. Do not convert them to npm
workspaces or add a plugin to the setup scripts from an external checkout.

Current bundled plugins:

- `plugins/FIT_pi` (`pi-fit`)
- `plugins/pi_questionare` (`@sloppymcslopperson/pi-questions`)
- `plugins/freshmaker` (`@sloppymcslopperson/pi-freshmaker`)

The external `@svyaddict/pi-git-commands` package is installed by the setup
scripts but is not vendored here.

### Making a plugin

When asked to "make a plugin that...", create a complete plugin package under
`plugins/<kebab-case-name>`:

1. Copy `templates/pi-plugin` to the new plugin directory.
2. Replace `__PACKAGE_NAME__`, `__PLUGIN_NAME__`, and `__DESCRIPTION__`.
3. Implement the extension under `extensions/` and add focused tests under
   `test/`.
4. Add the plugin to `setup.sh`, `setup.ps1`, and the plugin table in
   `README.md`.
5. Run the plugin's typecheck and tests.

Plugin rules:

- Keep each plugin independently installable with `pi install <path>`.
- Use a `"pi"` manifest in `package.json` and include the extension entrypoint.
- Keep runtime code in the plugin directory; do not rely on files outside it.
- Do not copy `.git`, `node_modules`, or old `fit/` boards into a plugin.
- Keep setup tests network-free by using fake `pi` and `git` executables.
