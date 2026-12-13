# Wake delivery

Without a delivered timer, run the read-only Kit due probe on every meaningful human request, resume, private
worker final, landing, or newly surfaced blocker. The first such event at or after 20 minutes from the last
full audit is due: re-arm if a timer is available, then run a full audit before starting unrelated next-batch
work. Earlier events get their normal event handling and do not count as a full audit. Do not wait for another
event once an event is due. Interim worker notifications are not meaningful events unless they surface a
blocker or new evidence. The CLI probe is `node .vibe-coding/kit/src/supervision/heartbeat-audit-due-cli.mjs
<ledger> [--minutes 20 --json]`; its JSON `due` field is authoritative. It schedules nothing and grants no
hook or wake capability. To prepare an event audit without arming a timer, render the canonical read-only
block with `node .vibe-coding/kit/src/supervision/heartbeat-arm.mjs --template`. It prints a template only; it
does not claim a delivered wake or write files. Fill every source and state from checks actually performed,
prepare the completed block in memory, and publish it through the Kit heartbeat pair writer, which checks
format before writing. Then reread the pair and run strict current validation. Never append unfilled
placeholders or claim unchecked work as complete.

The configured adapter may provide project-specific command strings for `arm`, `due`, `check`, `sweep`,
`inflight`, and `branches`; invocation overrides must not alter audit obligations. The Kit arm template accepts
`--commands '<JSON object>'`; values can use `{ledger}`, `{minutes}`, or `{interval}` placeholders.

At a delivered timer wake, re-arm before a fresh audit. Other meaningful events run discovery and the due
probe; if due, finish the full checklist and ledger write before unrelated next-batch work. Event handling
alone is not a full audit, and a one-shot waiter never replaces the recurring heartbeat.
