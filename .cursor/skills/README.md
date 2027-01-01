# General agent skills

Reusable skills for future repos. They are not tied to a codebase. Copy the ones you need into the repository:

```text
.cursor/skills/<name>/SKILL.md
```

Cursor Cloud Agents only see skills that live in the repo they are working on. Marketplace or machine-local skills can show up in the menu, but Cloud does not pin them as a mode. Commit the copy, push, and start a new Cloud run. ([Cursor forum, 8 Nov 2026](https://forum.cursor.com/t/cloud-agent-option-skill-does-not-enable-custom-mode-e-g-poteto-mode/177690))

## Skills

| Skill | Use when |
| --- | --- |
| [mr-audit-code](mr-audit-code/SKILL.md) | A PR or branch needs an audit of structure, requirements, overengineering, scope creep, unused abstractions and rule violations, bound to the exact SHA, with known limits of AI review, how to calibrate a reviewer against both defect and clean PRs, separating correctness from blast-radius risk, multi-pass first reviews, checking that tests verify (mutation testing, not coverage alone), and listing unrequested removals and quiet substitutions in the diff. |
| [mrs-security](mrs-security/SKILL.md) | A PR touches a database or RLS, auth, Edge Functions, media, network, user data, admin tools or secrets — includes issue-blind first pass before reading issue/PR rationale. |
| [agents-md-maintenance](agents-md-maintenance/SKILL.md) | You are adding to, trimming, or relocating rules in `AGENTS.md` / `CLAUDE.md`, turning recurring review findings into a diff-triggered checklist, or wording a rule so agents follow it (direct, not conditional), and keeping it true and in one place (no stale paths, no diverging copies, dependency rules enforced by a check, checking which rule files the tool actually loaded), and restating the rules that matter in the task brief, since a rule far back or after compaction is often broken, and pruning rules agents wrote for themselves so newer models do not over-comply. |
| [agent-loops](agent-loops/SKILL.md) | A repeatable task should run as a closed loop (bug report to PR, CI repair, dependency or CVE sweep, and the other templates), with a stop check and a human merge. Includes an issue-triage injection gate, a plan-then-claim label chain, a required CI check against test gaming, why command allowlists are not a security boundary, sandbox rules in every brief, treating third-party and MCP-served skills as code, and checking sibling PRs together (strict checks or merge queue), a reviewer at least as strong as the builder, when a role should be a skill rather than its own agent, treating hidden instructions in fetched pages (such as GitLab issue pages) as untrusted input, making gate hooks fail closed, treating agent config files in a repo (hooks, rules, MCP, tasks) as code you run, not trusting skill-directory rankings/badges, not opening untrusted repos directly in lagging AI IDE forks, explicit non-merge boundaries at the tool edge, and reviewing skills + MCP + memory together against cross-carrier composition, and treating desktop-app telemetry opt-outs as claims (CLI/API paths, secrets outside the working tree). |

When a change is both a product change and a security-sensitive one, run `mr-audit-code` and `mrs-security` and merge the verdicts.
