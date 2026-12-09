# Review log

Vera logs each finding from her reviews here, one row per finding.

On the first review of a PR she runs up to three passes. Passes 2 and 3 run in new sessions and receive prior findings: "We have already found X, Y, Z. Find something else." Re-review of a new SHA uses one pass.

Vera fills in all columns except Outcome. The user or Lazek sets Outcome at merge: real = fixed, noise = dismissed, duplicate = already existed.

After roughly two weeks we count real findings per pass and cost per real finding, and decide whether pass 3 (or 2) should be kept, run only on risky PRs (money, auth, data deletion, migrations), or dropped.

| Date | PR | SHA | Finding (short) | Pass | Model | Tokens/cost | Outcome |
|------|----|-----|-----------------|------|-------|-------------|---------|
| 2026-12-09 | #50 | 448d3cc | B1 log write failure stops playback (station.ts:87-89) | 1 | claude-opus-5-5 + gemini-4-neon | opus ~130k in/10k out (self-est.), gemini unknown | |
| 2026-12-09 | #50 | 448d3cc | B2 env secrets not wired into music log; vacuous test (open.ts:13, radio-main.ts:54, test:305) | 1 | claude-opus-5-5 + gemini-4-neon | opus ~130k in/10k out (self-est.), gemini unknown | |
| 2026-12-09 | #50 | 448d3cc | R1 seq leaks on list() (log.ts:343-345) | 1 | gemini-4-neon | unknown | |
| 2026-12-09 | #50 | 448d3cc | R2 sk-/data:/bearer patterns refuse real titles (log.ts:265-271) | 1 | claude-opus-5-5 + gemini-4-neon | opus ~130k in/10k out (self-est.), gemini unknown | |
| 2026-12-09 | #50 | 448d3cc | R3 clip before secret check (log.ts:158-161) | 1 | gemini-4-neon | unknown | |
| 2026-12-09 | #50 | 448d3cc | R4 play row timing / request row = page title / no row without playable (station.ts:87-89) | 1 | claude-opus-5-5 | opus ~130k in/10k out (self-est.) | |
| 2026-12-09 | #50 | 448d3cc | R5 skip/tip no callers; no log without DB url | 1 | Vera (verification) | n/a | |
| 2026-12-09 | #50 | 448d3cc | N1 two pg pools (radio-main.ts:53-54) | 1 | claude-opus-5-5 + gemini-4-neon | opus ~130k in/10k out (self-est.), gemini unknown | |
| 2026-12-09 | #50 | 448d3cc | N2 positional args (radio-main.ts:66) | 1 | claude-opus-5-5 + gemini-4-neon | opus ~130k in/10k out (self-est.), gemini unknown | |
| 2026-12-09 | #50 | 448d3cc | N3 readSubject [] secrets (log.ts:313-314) | 1 | gemini-4-neon | unknown | |
| 2026-12-09 | #50 | 448d3cc | N4 SQL CHECK vs originFits (log.ts:53-54) | 1 | gemini-4-neon | unknown | |
| 2026-12-09 | #50 | dfdb1af | B2 partly: RADIO_DAYS_MAIL_TOKEN not in secretValues (worker-env.ts:1-13) | 2 | Vera | n/a | |
| 2026-12-09 | #50 | dfdb1af | N: secretValues added twice (open.ts:14, radio-main.ts:54) | 2 | Vera | n/a | |
| 2026-12-09 | #50 | 11e4040 | LICENSE copyright holder changed to "the user" (LICENSE:3) | 3 | Vera | n/a | |
| 2026-12-09 | #50 | 479d2e9 | LICENSE:3 restored to "Daniel Hansson", but owner decided "PanamaDonne" (LICENSE:3) | 4 | Vera | n/a | |
