# Evidence record and deterministic check

Keep `proof.json` and check outputs/media in the session artifact directory.
The checker is a dependency-free Node.js 22+ program; it executes no commands
from the record and makes only `gh api` GETs in published mode.

```text
node <toolkit>\skills\prove\scripts\check-proof.mjs <proof.json> --root <clean-task-checkout> --artifacts <evidence-directory>
node <toolkit>\skills\prove\scripts\check-proof.mjs <proof.json> --root <clean-task-checkout> --artifacts <evidence-directory> --published
```

The first command checks captured evidence without network access. After upload/
comment publication, add hosted asset URLs and the exact comment receipt, then
use `--published`. Never install this checker into the target application's
dependencies or require a new test runner.

## Version 1 record

This example is a template, not observed evidence. Replace every placeholder
with actual results and hashes; the unfilled example must not pass.

```json
{
  "version": 1,
  "purpose": "delivery",
  "target": {
    "host": "github.com",
    "repository": "owner/repo",
    "pr": 42,
    "headSha": "<verified 40-character head>",
    "baseSha": "<verified 40-character base>"
  },
  "ask": "The agreed outcome.",
  "surface": "ui",
  "inputs": [
    { "path": "src/feature.ts", "sha256": "<SHA-256 of exact input bytes>" }
  ],
  "checks": [
    {
      "id": "save-flow",
      "kind": "command",
      "level": "observed",
      "status": "pass",
      "method": "<actual command or evaluation method, never executed by this checker>",
      "summary": "<actual result>",
      "evidence": { "path": "save-flow.txt", "sha256": "<SHA-256 of saved result>" }
    }
  ],
  "assets": [
    {
      "id": "saved-state",
      "kind": "image",
      "caption": "<what the capture establishes>",
      "file": { "path": "saved.png", "sha256": "<SHA-256 of captured media>" },
      "url": "https://github.com/user-attachments/assets/<actual-upload-id>"
    }
  ],
  "acceptance": [
    {
      "id": "save",
      "surface": "ui",
      "criterion": "Saving retains the requested changes.",
      "expected": "<agreed result>",
      "observed": "<actual observed result>",
      "status": "pass",
      "checks": ["save-flow"],
      "assets": ["saved-state"]
    }
  ],
  "limits": ["<material assumptions or untested scope>"],
  "publication": {
    "url": "https://github.com/owner/repo/pull/42#issuecomment-<actual-id>",
    "bodySha256": "<SHA-256 of the exact read-back UTF-8 comment body>"
  }
}
```

For non-UI proof use `surface: "non-ui"` and an empty `assets` list. Each
acceptance item still needs expected/observed results and a recorded check.
Use `purpose: "prototype"` only for an explicitly authorized prototype; it
returns `prototype`, never `proven` delivery. Prototype comments must say so.

`inputs` identifies relevant source, test, configuration, dependency, fixture
and generated files relative to the clean task checkout. Evidence/media paths
are relative to the authorized artifact directory. Paths escaping either root,
missing/empty files, changed bytes or mismatched candidate metadata fail.
Include all relevant inputs; the checker cannot discover omissions or account
for an unrecorded external service. Record tools/environment and mutable-data
limits in the check method/limits and revalidate when they change.

## What the verdict establishes

- `captured`: local record structure, references, candidate and hashes match.
  No claim of PR publication.
- `proven`: delivery record passed and exact comment/identity/current PR reads
  match its results, limitations and hosted attachments.
- `prototype`: explicitly limited demonstration, not delivery acceptance.
- `blocked` or `stale`: incomplete, failed, malformed, missing or changed evidence.
  Exit code 1; do not present it as done or rerun checks blindly.

Published mode verifies current head/base, target repository, exact comment ID,
author and body hash. Every image needs a nonempty-alt image embed; a video URL
must stand alone. Hosted media is read through `gh` and its bytes must match the
captured file digest; inaccessible or mismatched media cannot pass. The checker
supports canonical same-host GitHub
`user-attachments` URLs; an alternative artifact host needs manual verification
and remains a checker limitation, not permission for an unverified green result.
Keep media in ordinary Markdown paragraphs, not code examples or HTML.
Fenced/indented code, inline code, HTML code blocks and hidden comments do not
count as displayed media. This conservative check is not a full Markdown renderer;
inspect the actual PR presentation as well.

These are integrity checks, **not independent behavioral verification**. A hash,
file header, claimed `pass`, signed local file or comment does not establish
that media is genuine, an assertion is meaningful, or every requirement was
included. Prove still inspects actual evidence and original acceptance. Never
describe this checker as a formal proof of the application.

## Verification levels

| Level | Permitted claim |
|---|---|
| `inspection` | Contract/source/evidence reviewed; not an executed behavior. |
| `observed` | Named scenario ran and its outcome was observed. |
| `sampled` | Specified selected/generated inputs passed; not every input. |
| `bounded` | No counterexample within stated limits; no unbounded guarantee. |
| `exhaustive` | All reachable states of a specified finite model were checked; not the entire deployed system. |

The last three require `bounds` on the check: input domain/model limits and
assumptions. Use an existing property/model checker only when the risk and
project tooling warrant it. Where useful, show a regression assertion fails on
the original bug or a safe isolated defect; never mutate live code/data merely
to make a verification claim, or mandate mutation tests for every change.
