# text-check

Checks rule text by meaning: claims of key words, never/always/only words and numbers within one sentence of a section, whatever the wording around them or the line wraps.

A test of rule text that greps raw lines misses a rule that was re-wrapped onto two lines, and it passes a rule that was flipped
(`before` turned into `after`). `text-check` reads the text as sentences instead and asks whether one sentence holds all the
key words you name and none that you forbid. It uses no model, so the answer is the same on every run, and it costs nothing.
Node 22, no dependencies. It reads only the files you name (at most 1 MiB each), runs nothing and writes only to stdout and stderr.

Run: `node ~/.claude/tools/text-check/text-check.mjs --file <path> ...`
(from this repo's root also `node home/tools/text-check/text-check.mjs`). `--help` prints the usage.

```
usage: text-check.mjs --file <path> [--section <heading words> | --whole] (--has|--once|--none <claim> | --sentences <n>)... [--file <path> ...]
claim: terms joined by &, each term one or more wordings joined by |; a term starting with ! must be absent from the sentence
```

## Examples

A rule that must stay. It holds only while one sentence of dev's Start section says to work only in the worktree at the
absolute path the brief names, so a re-wrapped line still passes and a deleted or changed rule fails:

```sh
node home/tools/text-check/text-check.mjs --file home/agents/dev.md --section 'Start' --has 'work only & worktree & absolute path'
```

An old form that must be gone, anywhere in the file:

```sh
node home/tools/text-check/text-check.mjs --file home/CLAUDE.md --none 'wait for the tests'
```

## Flags

Checks run in the order given. Each `--file` starts again with the whole file as the scope. A flag's value is the next
argument, even when it starts with `--`.

| Flag | Meaning |
| ---- | ------- |
| `--file <path>` | The file the checks after it read. Repeat it for more files. |
| `--section <words>` | Limit the scope to a section: the first heading whose text contains the words, and its lines up to the next heading of the same or a higher level. When no heading holds the words the check fails, and each later check in that scope fails with `(no section)` until the next `--section` or `--whole`. |
| `--whole` | Make the scope the whole file again. |
| `--has <claim>` | At least one sentence of the scope holds the claim. |
| `--once <claim>` | Exactly one sentence holds it. |
| `--none <claim>` | No sentence holds it. |
| `--sentences <n>` | The scope has exactly `n` sentences (a whole number, 0 or more). |

## The claim

- Terms are joined by `&`. One sentence must hold all of them.
- Each term is one or more wordings joined by `|`. Any one wording is enough: `before|ahead of`.
- A term that starts with `!` must be absent from the sentence.
- An empty claim, an empty term or a term with no wording is a usage error (exit 2), reported before any file is read.

Text and wordings are folded before they are compared: lowercase, every backtick and `*` removed, every run of whitespace
(line ends and CRLF included) turned into one space, then trimmed. So `` `Never` `` in the file matches `never` in the claim.

Word boundaries: where a wording starts (ends) with a letter or digit, the character before (after) the match must not be a
letter or digit. `5 minutes` does not match `15 minutes`, and `never` does not match `nevertheless`.

## What a sentence is

- A frontmatter block at the top (`---` to `---`), heading lines and a table delimiter row are skipped.
- A fenced code block is one sentence.
- A table row is one sentence of its own.
- A blank line ends a paragraph, and a list item starts a new one.
- A paragraph is split after `.`, `!` or `?` followed by a space and a capital letter, a digit, a backtick, a quote, `(`, `*`
  or `[`. So `tess.md` is not a split.

## Output and exit codes

The command prints `file: <path>`, then one line per check, then a total:

```
ok has: <claim>
FAIL has: <claim> (closest: "<sentence>")
FAIL once: <claim> (<n> sentences hold it)
FAIL none: <claim> ("<sentence>")
ok section: <words>
FAIL section: <words> (no heading holds it)
ok sentences: <n>
FAIL sentences: <n> expected, <m> found
text-check: <ok> ok, <failed> failed
```

| Code | Meaning |
| ---- | ------- |
| 0 | every check held |
| 1 | a check failed |
| 2 | usage error, or a file that cannot be read |

A usage error is an unknown flag, a flag with no value, a check before any `--file`, a `--file` with no check, a bad claim or
a `--sentences` value that is not a whole number. A file that cannot be read, is a folder or is over 1 MiB prints
`text-check: cannot read <path>: <why>`.

## Layout

`text-check.mjs` reads the arguments and the files, prints the lines and sets the exit code. `lib/claims.mjs` is the pure
meaning checker (`ClaimError`, `foldText`, `parseClaim`, `sectionOf`, `sentencesOf`, `checkText`). To change a rule, edit
`lib/claims.mjs`.
