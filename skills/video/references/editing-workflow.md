# Reference-led demo video editing

Deliver an actual, watchable video, not just timestamps, a storyboard, a transcript,
or a proposed edit. Use the user's reference and feedback as the visual contract.

## Established editing defaults

- Tell a coherent end-to-end product story using real demo footage. Remove speaker
  cameras, stage layouts, slides, introductions, dead time, and unrelated material.
- Keep the complete demo application screen filling the video by default. Crop away
  the conference broadcast layout, not useful application context.
- Zoom only when a detail genuinely needs it. Begin at full view, ease into the
  detail, hold long enough to understand it, then ease back to full view and hold
  there before cutting. Do not use continual push-ins or cut away while zoomed.
- Use thin, rounded mint rectangles, unless the supplied reference calls for a
  different treatment. Highlight the right control, text, metric, or result in every
  meaningful shot. Prefer one clear target over several competing outlines.
- Rectangles must follow their subjects during scrolling, movement, resizing, and
  camera zooms. Do not leave a static rectangle behind on moving content.
- Favor readable pacing over the shortest possible runtime. Give prompts, results,
  confirmations, and transitions time to register. Slow down further when requested.
- Default to a silent export: no original stage audio, voice-over, narration, or
  added music. Include audio only when the user explicitly requests it.
- Keep the treatment screen-led and close to the reference. Do not add decorative
  title cards, captions, transitions, or branding without a reason grounded in the brief.

Explicit instructions for the current video override these defaults. Do not turn one
video's runtime, shot count, zoom count, or crop dimensions into a universal template.

## 1. Establish the source and reference

1. Inspect the provided reference itself: duration, dimensions, aspect ratio, frame
   rate, audio tracks, cuts, pacing, zoom behavior, highlight styling, and closing hold.
   Sample motion and transitions, not only the first frame.
2. Resolve the requested source recording and confirm its session, presenters, or
   subject. Start with supplied files and known media folders. Search bounded session
   history when the user mentions an earlier edit; do not repeat that search on
   follow-ups when the assets and recipe are already known.
3. Use available public or authorized connected sources only as needed. Local editing
   must not depend on Microsoft 365 authentication or Flight Deck being available.
   Obtain the recording and transcript when useful, then work locally.
4. Inspect timestamps and contact sheets to identify real demo boundaries. Detect
   embedded zooms, scrolling, tab switches, hover popovers, loading states, and other
   source-camera movement before choosing the cuts.

Ask for clarification only when an unresolved source, destination, or conflicting
requirement actually blocks the edit.

## 2. Build a reusable edit recipe

Keep the source footage, edit recipe, render code, and verification evidence together
in the task's working area. Put the final MP4 in the user's requested delivery folder.

Record source and reference identifiers, application-screen crop, output format,
source in/out points, integer output-frame counts, shot intent, camera envelopes,
highlight targets and timing, tracking anchors, viewport bounds, and expected totals.
Derive duration from frame counts to avoid rounding drift.

Arrange shots around observable steps and outcomes. A product lifecycle might be
build, validate, evaluate, publish, approve, discover, enable, use, and share; adapt
this to the actual recording rather than forcing those stages onto every story.

Preserve the truth of the footage. Do not fabricate UI, replace real evaluation
results, imply an approval succeeded when it failed, or splice unrelated states into
a false successful workflow. A failed side path may be omitted only when the
remaining story does not misrepresent the result.

For revisions, always reuse the immutable **original recording**, recipe and crops.
Never edit a previously delivered MP4, compressed master or rendered clip. Change
only the requested treatment or affected shots. Fingerprint tracking and render caches
so revised timing or geometry cannot accidentally reuse stale overlays.

## 3. Place and track highlights precisely

Name the intended target before choosing coordinates. Use consistent padding, rounded
corners, and enough contrast to remain visible without covering the content.

- Box the actual field, control, status, metric band, recipient, or output. Include
  complete labels and values; do not cut through text or miss the first metric.
- Treat an action and its confirmation as separate timed targets. For example, first
  highlight Approve, then the approval banner. Do not drag a box across unrelated UI.
- Show an outline only while its target is visible. Never highlight empty space,
  an obsolete control, a loading placeholder, or an unrelated area after a tab change.
- Choose tracking features from the same moving layer as the target. Avoid anchors
  spanning fixed browser chrome and scrolling content, or including the cursor,
  floating toolbars, changing selections, or large blank regions.
- For moving UI, track source frames or use verified keyframes. Check confidence
  and reacquire, choose a better anchor, or trim the source when tracking is unreliable.
  Briefly hiding an uncertain outline is better than drawing it on the wrong element.
- Apply highlights and footage through the same camera transform. Compositing
  source-coordinate overlays before zoom/pan is one reliable approach.
- Clip tracking boxes to the target's visible content viewport. A table outline must
  not run into a fixed input composer, toolbar, sidebar, or footer as the table scrolls.
- Keep per-frame overlay timestamps synchronized with the rendered frames. When using
  vector subtitle events for shapes, do not round starts into the future and introduce
  one-frame lag or gaps.

Use still previews to establish geometry, then inspect the encoded video during
zoom-in, hold, zoom-out, scrolling, and state changes. A correct midpoint does not
prove that a rectangle follows its subject.

## 4. Render locally and iterate surgically

Use this skill's bundled CLI and pinned requirements. Do not copy a renderer from an
old conversation or invent an unversioned script. The CLI uses FFmpeg, Pillow, NumPy,
OpenCV and JSON Schema; FFprobe is not required. Run doctor and the supplied tests on
the actual host before claiming that host's toolchain is supported.

Use hard cuts and restrained motion unless the reference dictates otherwise. Avoid
speeding up clicks and outcomes so much that their relationship becomes unclear.
Use pauses or stable result holds where reading time is needed.

Render changed shots separately and reuse unchanged validated clips. Stage the new
master, validate it, and replace only the known task-owned delivery after it passes.
Preserve unrelated files and keep a usable prior master during revision.

Changed shots decode the original recording. Only lossless, source-bound motion
caches may undergo further processing; insert pauses before the one final lossy
encode. Unchanged single-generation final-shot caches can be packet-copied into
assembly, never used to produce another edited shot. Preserve old masters solely
as review evidence. If original inputs cannot be resolved, report the missing
source rather than substituting a compressed export.

While actively iterating, retain useful warm caches. At delivery, remove only known
disposable intermediates and obsolete inspections; preserve sources, the recipe,
final master, and useful verification evidence. Never stop other apps or sessions
to make rendering or cleanup possible.

## 5. Verify the actual delivered experience

Before declaring completion:

1. Decode the entire final file and check duration, exact frame count, dimensions,
   aspect ratio, frame rate, expected audio policy, stream count, black gaps, and
   web-friendly playback metadata where applicable.
2. Inspect encoded opening, midpoint, and closing frames for every shot. For close-ups,
   also inspect zoom-in and zoom-out. Sample more densely around scrolling, clicks,
   tab changes, banners, and other tracking risks.
3. Verify that every close-up returns to the complete screen before its cut. Compare
   actual boundary frames with the full-screen source, not only the camera formula.
4. Verify highlight placement in the encoded output. Where practical, project the
   tracked source boxes through the camera transform and check the rendered borders.
   Also inspect semantics: geometry alone cannot prove it is the right control.
5. Confirm that labels, numbers, and results are readable, rectangles stay off fixed
   composers and chrome, the story remains truthful, and the final hold is stable.

Fix affected shots and repeat the relevant checks. Reuse unchanged evidence rather
than restarting research or re-rendering every clip, but validate each new final mux.
Do not claim real-time playback or listening review when only decoding and sampled
frame inspection were performed.

## 6. Deliver and retain the working project

Deliver the actual MP4 and retain the edit recipe plus bounded verification and
artifact inventory. For an existing OneDrive or SharePoint destination, verify the
provider's real filename, parent, URL, and current size; never guess a cloud link.
Do not create sharing links, change permissions, or publish messages without request.

Use native progress/artifact reporting when the host provides it. List the generated
deliverables or reference a complete manifest; do not report raw transcripts or
private source contents as progress.

Finish with the video link or location, runtime, and meaningful changes. Keep the
handoff short. On the next revision, resume this project instead of starting over.
