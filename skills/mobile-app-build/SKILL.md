---
name: mobile-app-build
description: "Use when packaging Android or iOS clients, verifying device builds or handling authorized distribution. Skip web-only changes."
---

# Mobile app build

Check the project's wrapper, target platform, build number, signing and release policy. Inspect the
actual flags and default side effects before starting. Packaging alone does not grant permission to
upload, distribute, install or submit. For a local build use a verified local-only path. If none exists,
stop before running a command that would publish.

For Capacitor with Next.js static export, read the [worked pipeline](references/capacitor-build.md)
and follow the relevant platform and environment steps. Other stacks use their project's build contract.
Never copy example flags, identifiers or credentials into an unrelated project.

- For signed builds check [identity and signing](references/identity-and-signing.md). Keep secrets out of source control.
- Before authorized distribution confirm environment, region and channel, immutable artifact identity
  and [upload behavior](references/build-equals-publish.md). Keep production on the approved release pipeline.
- For device acceptance check [device prerequisites](references/device-session-guards-and-errors.md).
- Report build, upload, device verification and store status separately, with evidence for each claimed step.
