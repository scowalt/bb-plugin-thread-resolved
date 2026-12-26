# Thread Resolved

A bb plugin that keeps asking a decision model two questions about each of your
threads:

> Is all of the work for this thread either resolved or picked up by another thread?
>
> How much of the work the person asked for in this thread is finished?

The model answers the first with its confidence that the answer is yes. At 70%
or more, the thread gets a green check in its sidebar row and a **Resolved**
chip above the composer showing that confidence. Below the threshold, the chip
shows a progress ring instead, empty or filled a third or two thirds, and the
sidebar row shows the same ring where the check would go. While an answer is on its
way (a few seconds after a turn ends, or while the model reads the thread) the
row shows a spinner and the chip reads **Checking…**.

## Install

```sh
bb plugin install 'git:https://github.com/scowalt/bb-plugin-thread-resolved.git@^0.4.0'
bb plugin update thread-resolved   # later releases in the same range
```

## How it decides

- **When it asks:** a few seconds after a thread goes idle, when one of its
  child threads goes idle or is archived, and on a one-minute sweep over every
  visible thread updated in the last `lookbackDays` days. The sweep asks again
  only when the thread or a related thread finished a turn, or a related
  thread was archived, deleted or started waiting on the person, since the last
  answer. Reading a thread, or a related thread starting a turn, costs no
  model call.
- **What it skips:** subagent threads, the ones another thread started. Their
  work is their parent's to finish, so they never get a check or a ring, and
  their parent's verdict reads their state and last reply instead. A thread's
  own turn ending asks again at once. A change in a related thread asks again
  at most every 15 minutes.
- **What the model reads:** the whole thread (user turns, messages from bb and
  other threads, agent replies, commands run, tool calls, files changed; file
  reads and reasoning are left out), capped at 60k characters by cutting the
  middle. A thread the model finds too long is asked again at 30k, then 15k. It also gets each child thread and each thread the transcript
  mentions, with its state (running, idle, archived) and the end of its last
  reply.
- **When it shows nothing:** while the thread works, waits on you, has queued
  messages, or failed. A new turn clears the check at once.
- **What counts as done:** an answered question, review or piece of research
  is done, unless the answer hands you action items, a to-do list, decisions
  or open questions; those keep the thread open until you say each is done,
  tracked elsewhere or dropped. A change is done only once it is in production (merged and
  deployed, released, published or installed) and someone checked it works
  there. Written, tested, committed, pushed or in a pull request is not done.
- **How much is done:** the model weighs four levels: none of it done, some of
  it done, most of it done with one final step left (shipping, checking, a
  decision, or action items for you), and all of it done. The ring shows the
  level it finds most likely, never a point between two. Only the check means
  done, so "all of it done" on a thread below the threshold shows two thirds. The levels fit any
  task, not only code.
- **Unsure means no.** A confidence below `threshold` (default 0.7) shows
  nothing. Changing `threshold` takes effect at once, without asking again.
- **New question, new answers.** Every stored verdict carries a hash of the
  question and its criteria, so a release that changes them re-judges each
  thread once.

## Model

`decisionModel` names the model as `provider/model`, the way OpenCode does. It
defaults to `opencode-go/jev-1.14`, OpenCode Go's decision model on its System
One endpoint. Go bills it at list price, $0.042 per 1M input tokens, from the
monthly allowance every Go model shares. $10 of `jev-1.14` a month uses all of
it on Go ($40 on Go Plus). With no `apiKey` set, the plugin reads the key
OpenCode saved in `~/.local/share/opencode/auth.json`. At 500 checks a day,
`jev-1.14` costs about $6.50 a month at list price, about two thirds of the
Go allowance.

Console models take the `opencode/` prefix: `opencode/jev-1.13-free` is free
with a small daily allowance, shared with anything else that uses OpenCode's
free models, and `opencode/jev-1.13` bills your pay-as-you-go balance. A bare
id such as `jev-1.13` names a Console model.

### Use OpenAI Decisions instead

Opting in sends the thread text and related thread details described above to
[OpenAI Decisions](https://developers.openai.com/api/reference/resources/decisions/methods/create)
instead of OpenCode. OpenAI bills the API account associated with the key.

1. On the bb server, save your OpenAI API key as plain text in
   `~/.config/bb-thread-resolved/openai-api-key`. Make the file readable only
   by the account that runs bb, with mode `600`.
2. Save the [organization ID](https://platform.openai.com/settings/organization/general)
   that owns the key in `~/.config/bb-thread-resolved/organization`. The plugin
   sends it in the `OpenAI-Organization` header on every Decisions request.
3. Run `bb plugin config thread-resolved set decisionModel openai/gpt-6-luna`.

The plugin and replay script read only those files for OpenAI. They ignore the
`apiKey` setting, OpenCode credentials, and environment variables. If the key
is missing or OpenAI refuses either question, the check reports an error
without trying another provider. Successful checks log the returned model,
requested organization, and request ID in `bb plugin logs thread-resolved`.

To switch back, run `bb plugin config thread-resolved set decisionModel opencode-go/jev-1.14`.
Switching models keeps existing verdicts. Use `bb thread-resolved check <thread-id>`
to ask the new model about a thread now.

### Call limits

`checksPerDay` defaults to 500 calls in any 24 hours across providers. Every
HTTP 2xx response counts, even if the body is invalid or a question was refused.
A failed request or HTTP error does not count. The count survives a reload.
At the cap, automatic checks wait until the oldest call is a day old. The CLI's
`check` still runs. Two checks run at a time.

An HTTP error other than a length limit pauses automatic checks for the
provider's `Retry-After` in seconds, or 5 minutes if it gives none.

```sh
bb plugin config thread-resolved set decisionModel opencode/jev-1.13-free
bb plugin config thread-resolved set checksPerDay 300
bb plugin config thread-resolved set threshold 0.8
bb plugin config thread-resolved set lookbackDays 7
```

## CLI

```sh
bb thread-resolved list [--json]               # threads judged resolved, with confidence and progress
bb thread-resolved judging [--json]            # threads awaiting a fresh verdict
bb thread-resolved status <thread-id> [--json] # stored confidence and progress, last error
bb thread-resolved check <thread-id> [--json]  # ask again now
```

## Develop

```sh
bun install --frozen-lockfile
bun run check                      # typecheck, tests, bb plugin build
bun run check:git-install          # build as a git install does, without dev dependencies
bb plugin install . --yes
```

Before changing the question or criteria in `src/judge.ts`, replay them on real
threads. This re-judges each thread with this checkout's question and prints
one JSON confidence per line, without touching stored verdicts:

```sh
bb thread-resolved list --json | jq -r '.[].threadId' | bun scripts/replay.ts
```

It uses the configured model. Pass `--model openai/gpt-6-luna` to try OpenAI
without changing settings. Replay reads the key and organization files where you
run the script and makes API calls outside the plugin's daily cap.

## Release

Merge to `main`. When the `check` job passes, the `release` job in the CI
workflow tags the next patch version and publishes a GitHub release, unless
only the README, tests, CI files or scripts changed since the last tag. There is no
tag or version bump to do by hand.

The tagged commit sits on top of the `main` commit and sets the version in
`package.json`, so the version on `main` stays behind the latest tag. To
release a minor or major version, set a version above the latest tag in
`package.json` in your pull request. It must be plain `X.Y.Z`; the `check` job
refuses prereleases.

A job releases only what `main` holds when it runs. If a newer commit changed
what ships, that commit's run releases both, so nothing is released while the
newest shipping commit fails its checks.

A `^0.x.y` install range admits patches only, so after a minor bump each
install needs `bb plugin update thread-resolved --range '^<version>'`.

bb installs releases from these tags and never accepts a moved tag, so never
move or delete one. Ship a fix as a new version.

## License

MIT
