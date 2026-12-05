# Archify bundled distribution

- Source: https://github.com/tt-a1i/archify
- Release: [v3.0.1](https://github.com/tt-a1i/archify/releases/tag/v3.0.1)
- Release commit: `2ab3cae7ac2c2a55d7386ca789d03c4fcd31816c`
- Distribution: https://github.com/tt-a1i/archify/releases/download/v3.0.1/archify.zip
- ZIP SHA-256: `b0b23bd28db314f04ca8ab9620fe20f8c1ac6474a3546bd8fe4679508aa1b7f5`
- The downloaded archive digest was checked against the GitHub release asset metadata on 2026-09-30. This digest identifies the original ZIP, not this adapted directory.

The full release distribution is vendored here so hello-omp setup copies local files without downloading packages, installing dependencies, or executing Archify. The release contains 106 files; only `SKILL.md` is adapted, and this provenance document is added. Runtime modules, schemas, templates, examples, and upstream references are unchanged. Text files retain LF line endings across checkouts.

## Local instruction changes

`SKILL.md` identifies version 3.0.1 and permits explicit Archify/interactive HTML requests (including `/skill:archify` and `/project-map` requests to create or update a diagram; `/project-map status` and stop/delete-only requests do not authorize rendering) or scoped updates under an already approved maintained-project-map declaration. It distinguishes durable documentation from task artifacts, uses staged full-gate validation and byte-identical publication for maintained maps, and separates manually reconciled working-tree navigation from native committed-source evidence. It requires concise nonblocking change notices, one integration owner, scoped freshness/unknowns, and truthful snapshot/status reporting. It disables update checks per invocation, requires authorization for remote brands, preserves browser protections, and separates installation verification from upstream execution. The no-shell fallback edits a template copy in the artifact directory, never the installed template, and discloses gates that could not run. These are agent instructions, not runtime enforcement, a background watcher, or an OS sandbox. Existing upstream authoring and validation contracts remain applicable within the documented evidence-mode boundaries.
<!-- target: claude, codex -->

For Claude Code and Codex deployments, hello-omp's target renderer replaces the OMP-specific invocation (`/skill:archify`) and the OMP discovery check in `SKILL.md` with the deploying CLI's equivalents. The OMP deployment is unchanged.
<!-- /target -->

## Updating

Select an explicit release and resolve its commit. Review the distribution's code, hooks, network access, dependencies and notices; verify its archive digest against release metadata. Replace the bundled distribution as a complete tree, reapply only the documented `SKILL.md` integration changes, and update this provenance record. Check deployment, preservation of an existing skill, idempotent reruns and OMP discovery before claiming installation success. Diagram/runtime verification requires a request authorizing that execution; static review and discovery do not prove rendering success. Do not use a moving branch, run `npm install`, or silently update from a delivery reminder.

## Licenses

Archify code is MIT licensed; retain [LICENSE](LICENSE), including the tt-a1i and Cocoon AI notices. The entire bundle is not uniformly MIT: preserve [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), [JetBrains Mono's OFL](assets/JetBrainsMono-OFL.txt), embedded notices and brand provenance. Individual marks may have attribution, share-alike, non-commercial or trademark restrictions. Bundling them does not clear every commercial or modified use.
