---
name: secret-repository-access
description: Use when a task needs a provider credential, API key, signing file, connection secret, or project runtime secret and this project selected a private GitHub secret repository.
---

# Secret repository access

When a task requires a credential, first read the project's `.vibe-coding/project.config.json` `secrets` metadata and its secret inventory or setup instructions. `secrets.repository` names the flat private GitHub repository (`<owner>/<project>-secret-key`) and `secrets.localPath` locates the local independent Git checkout relative to the **primary checkout root** (canonical: `secret-key`, isolated by `/secret-key/` in `.gitignore` and NOT registered as a Git submodule; legacy installations may use `../<project>-secret-key`). Treat these as locations, not secret values. Follow the project's environment, identity, access and authorization rules.

When running inside a linked Git worktree, always resolve `secrets.localPath` relative to the primary checkout root (the parent directory of `git rev-parse --git-common-dir`), never relative to the linked worktree root, and never duplicate plaintext secrets inside worktrees.

Use the existing private clone and documented file/key mapping to locate the needed value; inspect only the relevant file and field, and use the selected environment. The secret repository may contain plaintext so authorized users can view it in GitHub. If the clone is absent, verify the configured GitHub repository is `private`, verify `/secret-key/` is ignored by `.gitignore` (when `secrets.localPath` is `secret-key`), and ensure the current identity has access before cloning to the configured path (or running `node .vibe-coding/kit/cli.mjs secrets prepare --project-root .`). Never commit secrets into the application repository, never register `secret-key` as a Git submodule, and never create or adopt a replacement repository when access fails. If a credential or mapping is absent, report its name and the blocked operation rather than guessing or using another environment.

Pass values only to the authorized operation through the project's approved process environment or restricted temporary file path. Do not put values in the application repository, command arguments, logs, chat, tests, fixtures or artifacts. Do not print complete secret files. Update, rotate or delete credentials only when authorized and through the project's documented workflow; a read does not authorize changes. The secret repository is the chosen authority, while runtime copies must follow project policy.
