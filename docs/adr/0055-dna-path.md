# 0055: DNA path

- Status: accepted. Date: 2026-12-01 (the owner).

## Context

- After the simple ladder ([0053](0053-simple-ladder.md)) stale pins broke main: a part changed text, and a test that pins that
  text was not in the part's files. sl-8 updated 9 such tests, and tess then found 3 more broken on main.
- The owner sees how DNA copies and repairs itself as the model for moving forward in one straight line: copy from one template,
  check the copy at once, fix the new strand and never the old one.
- The job ran in three parts at layer 1: dp-pairs (partner tests), dp-truth (main is the truth) and dp-names (the name table and
  this record).

## Decision

1. Partner tests (dp-pairs). A part's files include the tests that pin its changed text, found by the file's path, by the name
   the tests read it by and by each old phrase the change edits or removes. The boss passes the file list whole, and never adds
   or drops a file. dev hands each partner to the helper that changes the text it pins, and reports each as `stale pin:` or
   `unchanged: <why>`. tess reports a test broken on main as a pair with the text file it pins. These are plain rules, with no
   script. Where they live: `home/skills/brainstorm/SKILL.md`, `home/agents/lex-brainstorm.md`,
   `home/skills/plan-writing/SKILL.md`, `home/skills/ladder/SKILL.md`, `home/skills/ask-owner/SKILL.md`, `home/agents/dev.md`,
   `home/agents/dev-part.md`, `home/agents/dev-docs.md` and `home/agents/tess.md`.
2. Main is the truth (dp-truth). A clash with main outside what the brief changes is fixed in the newest change while its lane is
   open, never by bending main. What the brief changes on purpose wins, and its old pins are partners to update. Where it
   lives: `home/CLAUDE.md` (Git), `home/skills/git-linear-history/SKILL.md` and `home/agents/dev.md`.
3. Checkpoints: nothing waits. tess and the owner are the sensors; a break found on main becomes a new small layer-1 fix job,
   closer to DNA's damage tolerance than to a checkpoint pause. The old sentence in `home/CLAUDE.md` that held new pieces on a
   failing base line is gone. git-tidy's `base` line still holds main's shape: every tick reports a dirty base, a merge commit
   or a stale checkout (`home/tools/board/README.md`).
4. The name table (dp-names) is in `docs/how-it-works.md`, section [DNA names](../how-it-works.md#dna-names). Commands, board
   output and file names keep today's words.

## Not adopted

- A pairs script, tool or command that maps tests to text. The owner: plain rules are enough, no script.
- A checkpoint pause on a break found on main. The owner: nothing waits.
- Renamed commands, board output or file names. The owner: they keep today's words.
- Changes to board, land or hook code. The owner: out of scope.
- Mutation signatures and replication timing from the research. Not taken up: they go on the leftovers list by default, which is
  not an owner call.

## The biology behind it

| Idea or table row | DNA mechanism | Sources |
| ----------------- | ------------- | ------- |
| partner tests, base pairing | base selection by the polymerase, the first of three steps in a row | [A] [B] [C] |
| dev's own-section check, proofreading | the same polymerase removes a wrong base at once, before it extends | [A] [B] [C] |
| lex's review, mismatch repair | a separate system right behind the copy finds a mismatch and fixes the new strand | [B] [C] |
| main is the truth, strand discrimination | the new strand is fixed while it is marked; once the mark is gone, old and new cannot be told apart | [C] [G] [H] [I] |
| tess and the owner's bug reports, checkpoint sensors | a checkpoint senses damage and pauses the cell cycle to repair it | [T] [U] |
| nothing waits on a break | damage tolerance: the copy goes on past damage and the gap is filled later | [O] [P] |
| question rounds and the aligned brief, licensing | each origin is licensed once per cycle and fires once | [Q] [R] [S] |
| push on every land, second copy | recombination restores a broken copy from the intact sister copy | [N] |

Copy fidelity, the three steps in a row, each number with two sources:

| Step | Error rate or gain | Sources |
| ---- | ------------------ | ------- |
| Base selection | about 1 error per 10^4 to 10^5 bases | [A] [B] [C] |
| Proofreading | 10 to 100-fold on average, up to about 1000 | [A] [B] [C] |
| Mismatch repair | 100 to 1000-fold | [B] [C] |
| Overall | about 1 error per 10^9 to 10^10 bases copied | [A] [C] |

These numbers come from reviews older than 2023 ([A] 2018, [B] 2009, [C] 2012); no review from 2023 to 2026 restates them. The
mechanisms have sources from 2023 to 2026: [G] and [L] for mismatch repair, [N] for recombination, [O] and [P] for damage
tolerance, [R] and [S] for licensing, [T] and [U] for checkpoints.

## Limit of the analogy

In DNA the new strand is the one in error, so the cell fixes it. Here the newest change carries what the owner asked for. So
"main is the truth" holds only for what the brief does not mean to change; what the brief changes on purpose wins, and its old
pins are partners to update. A checkpoint also differs: a cell pauses, and this setup does not.

## Sources

- [A] Bebenek A, Ziuzia-Graczyk I. Fidelity of DNA replication - a matter of proofreading. Curr Genet 2018;64:985-996. doi:10.1007/s00294-018-0820-1 (PMC6153641)
- [B] Kunkel TA. Evolving views of DNA replication (in)fidelity. Cold Spring Harb Symp Quant Biol 2009;74:91-101. doi:10.1101/sqb.2009.74.027 (PMC3628614)
- [C] Fijalkowska IJ, Schaaper RM, Jonczyk P. DNA replication fidelity in Escherichia coli: a multi-DNA polymerase affair. FEMS Microbiol Rev 2012;36:1105-21. doi:10.1111/j.1574-6976.2012.00338.x (PMC3391330)
- [D] Kong A et al. Rate of de novo mutations and the importance of father's age to disease risk. Nature 2012;488:471-5. doi:10.1038/nature11396
- [E] Porubsky D et al. Human de novo mutation rates from a four-generation pedigree reference. Nature 2025;643:427-436. doi:10.1038/s41586-025-08922-2
- [F] Jonsson H et al. Parental influence on human germline de novo mutations in 1,548 trios from Iceland. Nature 2017;549:519-522. doi:10.1038/nature24018
- [G] Collingwood BW, Witte SJ, Manhart CM. Action-at-a-distance in DNA mismatch repair. Biomolecules 2024;14(11):1442. https://www.mdpi.com/2218-273X/14/11/1442
- [H] Mardenborough Y et al. Tetramerization of MutS enhances daughter strand incision. J Biol Chem 2025. doi:10.1016/j.jbc.2025.110881
- [I] Piscitelli JM et al. The Mlh1-Pms1 endonuclease uses ATP to preserve DNA discontinuities as strand discrimination signals. bioRxiv 2024 (preprint). doi:10.1101/2024.06.13.598860
- [J] Piscitelli JM et al. Mlh1-Pms1 ATPase activity is regulated distinctly by self-generated nicks and strand discrimination signals. Nucleic Acids Res 2025. doi:10.1093/nar/gkae1253
- [K] Erie DA, Weninger KR. Single-molecule and structural studies of DNA mismatch repair. Curr Opin Struct Biol 2024;89:102917. doi:10.1016/j.sbi.2024.102917
- [L] Klassen R et al. Mismatch repair operates at the replication fork in direct competition with mismatch extension by DNA polymerase delta. J Biol Chem 2023;299:104598. doi:10.1016/j.jbc.2023.104598
- [M] Tufail M. DNA repair pathways in breast cancer: from mechanisms to clinical applications. Breast Cancer Res Treat 2023;200:305-321. doi:10.1007/s10549-023-06995-z
- [N] Raina VB, Jessop A, Greene EC. Biochemical mechanisms of genetic recombination and DNA repair. Annu Rev Biochem 2025;94:161-193. doi:10.1146/annurev-biochem-083024-113931
- [O] Falbo L, Costanzo V. Replicative gaps in DNA damage tolerance, genome instability, and cancer therapy. Mol Cell 2026;86:1200-1216. doi:10.1016/j.molcel.2026.02.018
- [P] Saldanha J et al. The adaptive mechanisms and checkpoint responses to a stressed DNA replication fork. Int J Mol Sci 2023;24:10488. doi:10.3390/ijms241310488
- [Q] Costa A, Diffley JFX. The initiation of eukaryotic DNA replication. Annu Rev Biochem 2022;91:107-131. doi:10.1146/annurev-biochem-072321-110228
- [R] Li N, Gao N, Zhai Y. DDK promotes DNA replication initiation. Curr Opin Struct Biol 2023;78:102504. doi:10.1016/j.sbi.2022.102504
- [S] Yadav AK, Polasek-Sedlackova H. Quantity and quality of MCM complexes couple replication licensing to genome integrity. Commun Biol 2024;7:167. doi:10.1038/s42003-024-05855-w
- [T] Yates LA, Zhang X, Burgers PM. DNA damage and replication stress checkpoints. Annu Rev Biochem 2025;94:195-221. doi:10.1146/annurev-biochem-072324-031915
- [U] Yates LA, Zhang X. Phosphoregulation of the checkpoint kinase Mec1(ATR). DNA Repair 2023;129:103543. doi:10.1016/j.dnarep.2023.103543
- [V] (same as [P]) ATR "stabilizing the replication fork, promoting DNA repair, and controlling cell cycle and replication origin firing".
- [W] Nickoloff JA et al. Cellular responses to widespread DNA replication stress. Int J Mol Sci 2023;24:16903. doi:10.3390/ijms242316903

## Consequences

- The rules are global (`home/`), so in other projects a snapshot or string test that pins changed text is a partner test too.
- Nothing in the tools changed: no board, land or hook code, no new command, no renamed word.
