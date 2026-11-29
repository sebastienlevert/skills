# Focused experience-state evidence

Choose the states that could expose this change's failure, not an exhaustive
viewport checklist. Reuse current browser checks/media and the application's
existing visual conventions.

| Flow/state | Viewport or device | Expected visible/state result | Existing check/capture |
|---|---|---|---|
| Primary interaction and meaningful final state | Main supported viewport | Observable acceptance, not just page load. | Reuse or capture actual flow. |
| Relevant loading/empty/error state | Only where changed or materially affected | Recovery, useful feedback, no hidden failure. | Existing fixture/flow when available. |
| Important layout boundary | Narrow/touch or other changed boundary | Usable controls and readable content. | One affected viewport, not every size. |

Omit irrelevant rows. Include open dialogs, long content, keyboard interactions,
dark mode or changed orientation only when acceptance or impact calls for them.
Do not invent a matrix for non-UI changes.

Try unfamiliar actions on one viewport first so a missing selector does not
repeat across every device. Batch the relevant states in one browser session;
wait for meaningful state/animation completion rather than fixed long sleeps.
Prefer stable accessible selectors. Check expected behavior/state/network effects
and relevant page/console errors, then capture. A failed step or unavailable
viewport is a visible gap, not a silently skipped pass.

Inspect a contact sheet if already produced, then inspect selected individual
captures at useful resolution. Mechanical checks can miss a confusing layout.
Assess whether a user can find, perform and understand the requested action;
separate subjective design observations from demonstrated acceptance failures.
No numeric design score or separate model judge is mandatory.

Record each material state in the acceptance evidence, including viewport and
test-data assumptions. A small recording can cover several transitions; a still
image can show the final state. Stop when the chosen acceptance risks have
credible evidence, not after a preset number of polish/capture rounds.
