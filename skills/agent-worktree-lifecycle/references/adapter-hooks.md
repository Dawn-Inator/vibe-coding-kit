# Project adapter hooks

Read when configuring the project adapter or when a lifecycle step fails inside a hook.

The configured project adapter is a project-owned module with named lifecycle hooks; the generated empty
hook map is a valid no-op. Projects may opt into `afterCreate`, `beforeCandidate`, `verifyCandidate`,
`beforePush`, and `afterLand`. A thrown error, `false`, `{ ok: false }`, or `{ skip: true }` rejects that
hook. Failures before a push stop it; `verifyCandidate` and `beforePush` also reject changes to candidate
`HEAD`, working-tree status, or kit pin. `afterCreate` failure leaves the new worktree for inspection.
`afterLand` runs after a successful push, so its failure cannot undo the remote change; the local worktree
and branch are kept for inspection. Enable only the checks your project defines in its adapter module.
During `finish`, `verifyCandidate`, `beforePush`, and `afterLand` share the finish lock's remaining hold-time
budget. A slow hook can fail when that budget expires; an `afterLand` timeout occurs after the push lands,
so the local worktree and branch remain for inspection.
