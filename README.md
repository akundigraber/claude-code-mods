# claude-code-mods

Panes for Claude Code when you run many sessions at once: what each one is doing, which one is waiting for you, and
what is left behind in which worktree.

## open-work

`/open-work` opens a pane beside the chat with every Claude Code session on this machine and the git worktrees they
work in. Nothing runs until you type it: a session that never asks for the pane checks nothing in the background.

- **Grouped by status:** *Asks you* (a question or a plan waits for your answer), *Working*, *Idle*, *Closed*, and
  worktrees with *No session*. A bar at the top counts them.
- **Per session:** what it runs right now (the Bash call's own description), how long it has been running, the CPU it
  uses together with everything it started, test progress, its running subagents (🤖) and forks. A conversation open
  in two places counts once.
- **Per worktree:** changed and new files, commits not yet in main, age, and whether it has a PR. A press asks the
  session on it (or this one) to look into it. A worktree whose work is already in main can be removed with two
  presses; nothing goes when a file changed since the check.
- **Closed sessions:** for a worktree no open session is on, the pane finds the closed session that worked there, so
  you know which one to resume.
- **Another machine:** set a server, and a switch shows the sessions running there instead, read over SSH. A press on
  a row copies the command that resumes that session there.
- **Light on the machine:** every ten seconds it reads only the transcripts that changed since the last look.

`/factory` opens a board of your backlog: ideas, plans, build, review, waiting for you, done. It is read from GitHub
issues (with `gh`) and from a [Shiipdeck](https://github.com/akundigraber) `deck.json` where a repository has one,
next to the worktrees and branches that work on each card.

### Settings

`/config`, then the rows of open-work, or in `~/.claude/settings.json`:

```json
"pluginConfigs": {
  "open-work": {
    "options": {
      "remoteHost": "me@build.example.com",
      "remoteName": "build box",
      "remoteKey": "~/.ssh/build_key",
      "remoteSudo": false
    }
  }
}
```

All are optional. Without `remoteHost` there is no switch and nothing is asked over SSH. `remoteSudo` reads sessions
that run as root, with `sudo -n` (no password prompt).

## ssh-tunnel

`/ssh-tunnel` opens a pane for an SSH tunnel to a folder on a server: agents there write HTML previews or mocks, and
you open them in your own browser. Start and Stop, the files the server lists, and who holds the port when it is not
the tunnel.

Settings: `host` (user@host or a name from `~/.ssh/config`), `key`, `port` (8765), `folder` (`previews`), `sudo`.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install open-work --marketplace akundigraber/claude-code-mods
/plugin install ssh-tunnel --marketplace akundigraber/claude-code-mods
```

From a shell:

```
claude plugin install open-work --marketplace akundigraber/claude-code-mods
```

Answer `y` to add the marketplace, then pick a scope. In the desktop app: click + next to the prompt box, then
Plugins, Add marketplace with `akundigraber/claude-code-mods`, then Add plugin.

Needs a Claude Code version with mods (hooks modules), `git`, and `gh` for PRs and issues. Made on macOS; on Linux the
panes work, copying to the clipboard and opening links do not yet.

## Develop

```
claude plugin validate open-work
claude plugin test open-work
```

## License

MIT
