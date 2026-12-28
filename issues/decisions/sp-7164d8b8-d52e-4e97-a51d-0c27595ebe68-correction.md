# Decision: sp-7164d8b8-d52e-4e97-a51d-0c27595ebe68 (three sentences of the record, corrected during the review)

## Question

The review bot blocked the pull request of the isolation review (#2367) with four unmet criteria and no finding. Three
sentences of the record are narrower than the program's delivery process or than what the review was asked to deliver. Are
they corrected, or does the review change what it wrote? Read against `2c1c11456`, the head of that pull request.

## Decisions

### 1. The source of the temporary tests

The Task says "No temporary test is committed". The review copied the source of its proofs into a Markdown file of
`issues/decisions/`.

- Keep the sentence and delete the copy: rejected. The implementers of the new issues would write again the setups that show
  the defects, and could not tell whether they test the same thing.
- Allow the copy of every confirmed finding: rejected. A finding that becomes a known limit has no implementer.
- No test suite, test file or harness changes, and the proofs of the findings that become issues are copied as text: chosen.
  It keeps what the sentence is for, that no test which asserts a defect runs in a suite. A proof file that also shows a
  limit is copied whole.
- The repository is public, so the copy shows defects that are not fixed yet. That is accepted: nothing in it gives a stranger
  access to anything, the record describes the same defects in words, and those that concern a space are in code that
  `develop` does not have.

### 2. The grouping of the new issues

The Task groups them "by the code they change" and points to `.github/ISSUE_FORMAT.md`, which allows one mechanism per issue.

- One mechanism per issue: rejected. The Delivery process of the program epic replaces that rule for this program.
- "Findings whose fixes change the same files are one issue": rejected as proposed. The issues on a shared event
  (sp-834a0337-dc61-419c-af42-313f9a49e05f, sp-d8c4d874-c8de-4f6d-a3ee-6b1547cfe128 and
  sp-3120eedf-cf3f-4b66-8093-482ad268fe21) change some of the same files and are apart because one issue would be too large. The
  two findings of sp-a91333e5-a3ca-440f-88ae-434c6c8c617f change different source files and are together because both lose
  typed text in the Apple app when a space changes. The sentence would forbid both.
- Findings with the same files, or with the same kind of loss in the same client, may share an issue, and one that would grow
  too large is split: chosen. Issues that share a file still wait for each other.

### 3. Which open issues block a new one

The Task names "the open issues whose `## Touches` overlap its own". sp-e96b1e6f-0439-49d5-a5c2-1e8b9d175eb7,
sp-85f70ad8-cc19-4e9d-b41d-ac5dc4f010db and sp-5a92c6f8-ae8a-4bf0-9e02-7738ec89385c, outside the program, overlap and are
`spec:proposed` without an approval.

- They block: rejected. The program would wait for work that nobody has approved, possibly for good.
- Only approved issues block: chosen. The rule keeps two issues that can be started at the same time from changing one file,
  and a proposal cannot be started. Who approves one of them later compares its `## Touches` with the open issues then.
- "Directly or through another" is written out. That is how `.github/ISSUE_FORMAT.md` reads the rule.

## Spec change

Old, Task 3:

> No temporary test is committed.

New:

> No temporary test is committed as a test: no test suite, test file or harness changes. The source of the proofs of the
> findings that become issues is copied as text into `issues/decisions/` under this issue's id, for the implementers.

Old, Task 4:

> New issues are grouped by the code they change, follow `.github/ISSUE_FORMAT.md`,

New:

> New issues are program-scale (program epic sp-8f57fc03-6223-440a-a6b1-525a9f722da6, Delivery process). Findings whose fixes
> change the same files, or that lose the same kind of thing in the same client, may share one issue although they are more
> than one mechanism; findings that would make an issue too large stay apart. Otherwise new issues follow
> `.github/ISSUE_FORMAT.md`,

Old, Task 4:

> Each is blocked by the open issues whose `## Touches` overlap its own,

New:

> Each is blocked, directly or through another, by the open issues with `spec:approved` whose `## Touches` overlap its own (an
> issue that is only `spec:proposed` cannot be started and blocks nothing),

Nothing else of the record changes. sp-ae90ef97-aab2-4e3d-b95e-da83b04001ff takes the rule for findings from this record and
so follows the corrected one.

## Actor and model

Actor: `claude-delegated-by-david`, under the Autonomy section of `issues/README.md`. Model: `claude-opus-5-6`.
Date: 2026-12-23.
