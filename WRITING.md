# Workloom writing guide

Use this guide for prose that Workloom generates. Follow higher-priority
instructions and the project's language, templates and formats.

This is an original Workloom profile informed by ASD-STE100 Issue 9 and IETF
requirement language. It is not a complete STE implementation or certification.
Do not copy the standard or its dictionary into generated artifacts.

Uppercase requirement words use BCP 14 meanings from RFC 2119 and RFC 8174.

## Choose the profile for each output

| Output | Profile |
|---|---|
| Skills, instructions, issues, epics, ADRs, plan comments, specs, PR descriptions and technical review/proof comments | Technical |
| Replies, progress updates, conversational handoffs, papers, research briefs and research narratives | Conversational |

Select by output type, not by the owning skill or the previous handoff.
A research brief stays conversational; an issue drafted from that research uses
the technical profile. A chat reply about the issue stays conversational.
Papers and research remain conversational even when their subject is technical.
Included requirements can keep precise requirement language without changing the
surrounding narrative into a procedure manual.

Read the guide before writing and reuse it while unchanged. Recheck the profile
when the output changes. Do not create a writing-policy file in a user's
repository or start initialization merely to apply this guide.

## Preserve meaning in both profiles

- A style edit MUST NOT change facts, quantities, units, dates, code, commands,
  URLs, identifiers, quotations, requirement IDs or logical conditions.
- Preserve requirement force, status, uncertainty, privacy and action authority.
  A proposal does not become accepted because its wording sounds decisive.
  A report does not become verified evidence because its sentences are short.
- Use established project terms and aliases from the authorized project's
  GLOSSARY.md. Keep technical names and native state names exact. Missing terms
  remain proposals unless scoped document writes are already authorized.
- State the actor and action clearly. Prefer active voice and concrete verbs.
  Use one action per instruction step; split dense clauses without losing their
  conditions, exceptions or sequence.
- Keep evidence near the claim. Distinguish observed, reported, inferred,
  proposed, failed, pending and not tested. Do not turn missing data into zero,
  certainty or a successful outcome.
- Preserve supplied source text unless its editing is authorized. Do not rewrite
  code, quotations or structured payloads to make them look like simpler English.

## Technical profile

Use short, direct sentences and explicit subjects. A requirement should make
clear who acts, under which conditions, and what observable result is expected.
Use imperative steps for procedures.

Follow the project template. Where useful, separate context, requirements,
rationale, verification, risks and open decisions. Do not add full RFC boilerplate,
Status of This Memo, IANA sections or other irrelevant structure merely for style.
Descriptions and rationale can use ordinary prose; not every sentence is a
normative requirement.

### Express requirement levels accurately

Prefer the five primary forms for new formal requirements. Preserve equivalent
terms when an existing project contract uses them.

| Word | Meaning |
|---|---|
| MUST; REQUIRED; SHALL | A mandatory requirement within the stated scope. |
| MUST NOT; SHALL NOT | A prohibition within the stated scope. |
| SHOULD; RECOMMENDED | Normally follow it. A valid exception needs its consequences understood and weighed. |
| SHOULD NOT; NOT RECOMMENDED | Normally avoid it. A valid exception needs its consequences understood and weighed. |
| MAY; OPTIONAL | A permitted option, not uncertainty about whether something happens. |

Use requirement words sparingly for real contract obligations, not unsupported
preferences or unnecessary implementation details. State the reason for a
recommendation and important consequences of an exception when useful.
MAY expresses permission; use words such as "might" or "could" for uncertainty.
Writing a permission does not grant user, tool or policy authority.

Declare the BCP 14 convention once when a new document uses these keywords.
Only uppercase forms carry their special BCP 14 meanings. Lowercase words keep
their ordinary English meaning in context. Normative text can still be binding
without uppercase keywords: preserve existing lowercase obligations and do not
downgrade them when applying this convention.

Do not replace MUST with SHOULD, or capability with permission, merely to improve
tone. Keep proposed requirements and unresolved decisions visibly proposed.

## Conversational profile

Replies, papers and research use a clear colleague-to-colleague voice. Lead with
the useful point, explain why it matters, and use natural transitions. Keep the
argument and requested depth, not unnecessary ceremony.

Papers and research MUST remain conversational even on technical subjects.
Do not force every thought into an isolated sentence or every paragraph into
requirement language. There is no fixed sentence-length gate for this profile.
Use paragraphs and lists where they help the reader, without turning narrative
into a maintenance checklist.

Keep the same care with facts and terminology. Separate evidence, interpretation
and recommendation. Retain contrary evidence, source dates and meaningful limits.
Warmth, examples and accessible explanations must not invent demand, confidence,
agreement or results.

Quoted or included formal requirements retain their force and exact identifiers.
The surrounding paper or research narrative still uses the conversational profile.

## Check before delivery

1. Is the profile right for this output, including a changed handoff?
2. Are the actor, conditions and action clear?
3. Did facts, identifiers, requirements, uncertainty and authority stay unchanged?
4. Are requirement words used with the intended meaning, rather than as emphasis?
5. Are sources, proposals and verification limits still visible?

These checks establish writing consistency, not factual truth, live-agent
adherence or formal STE compliance. Full compliance requires the applicable
writing rules, approved dictionary and technical-term rules. A glossary entry or
a passing contract test does not establish that approval.

## Reference standards

- [ASD-STE100 Issue 9 overview](https://www.asd-ste100.org/about_STE.html):
  writing rules, controlled dictionary and project technical nouns/verbs.
  Issue 9 was published on January 15, 2025.
- [ASD guidance on AI use](https://www.asd-ste100.org/STE_downloads.html):
  clear-looking output is not verified compliance or endorsement.
- [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119.html):
  requirement levels and careful use of imperatives.
- [RFC 8174](https://www.rfc-editor.org/rfc/rfc8174.html):
  uppercase/lowercase meanings and normative text without keywords.
