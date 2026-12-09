# Review log

Vera logs each finding from her reviews here, one row per finding.

On the first review of a PR she runs up to three passes. Passes 2 and 3 run in new sessions and receive prior findings: "We have already found X, Y, Z. Find something else." Re-review of a new SHA uses one pass.

Vera fills in all columns except Outcome. The user or Lazek sets Outcome at merge: real = fixed, noise = dismissed, duplicate = already existed.

After roughly two weeks we count real findings per pass and cost per real finding, and decide whether pass 3 (or 2) should be kept, run only on risky PRs (money, auth, data deletion, migrations), or dropped.

| Date | PR | SHA | Finding (short) | Pass | Model | Tokens/cost | Outcome |
|------|----|-----|-----------------|------|-------|-------------|---------|
| … | … | … | … | … | … | … | … |
