# Review-logg

Vera loggar varje fynd från sina granskningar här, en rad per fynd.

På första granskningen av en PR kör hon upp till tre pass. Pass 2 och 3 körs i nya sessioner och får tidigare fynd: "Vi har redan hittat X, Y, Z. Hitta något annat." Omgranskning av en ny SHA görs med ett pass.

Vera fyller i alla kolumner utom Utfall. Daniel eller Lazek sätter Utfall vid merge: äkta = fixat, brus = avfärdat, dubblett = fanns redan.

Efter cirka två veckor räknar vi äkta fynd per pass och kostnad per äkta fynd, och bestämmer om pass 3 (eller 2) ska behållas, bara köras på riskfyllda PR:er (pengar, auth, borttagning av data, migrationer) eller slopas.

| Datum | PR | SHA | Fynd (kort) | Pass | Modell | Tokens/kostnad | Utfall |
|-------|----|-----|-------------|------|--------|----------------|--------|
| … | … | … | … | … | … | … | … |
