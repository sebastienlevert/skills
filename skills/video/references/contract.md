# Video v1 script and platform contract

## Platform status

| Platform | Contract | Verification status |
|---|---|---|
| Windows 11 x64, CPython 3.12 | Native Python, pathlib paths, software FFmpeg; PowerShell invocation | Integration-tested on Windows x64 by this bundle's recorded test run. |
| macOS 13+ x64 / Apple Silicon | Same Python CLI; compatible pinned wheels and FFmpeg with libass/libx264 required | Implemented target; run the suite on that actual Mac. Not certified by Windows results. |
| Linux glibc x64 / ARM64 | Same Python CLI; compatible pinned wheels and FFmpeg required | Implemented target; run the suite on that actual Linux host. |
| WSL2 | Treat as Linux, with Linux Python, binaries and paths | Not a way to reuse a Windows toolchain lock. |
| Windows ARM64, musl/Alpine, PyPy, Python other than 3.12 | Outside v1 | Rejected by doctor. |

The renderer contains no PowerShell/cmd/bash command strings, Windows-only null
device, hard-coded home directory, platform font path, GPU requirement or cloud SDK.
It launches argument arrays with `subprocess`, uses `os.devnull` and Pillow's bundled
font, and records the actual platform and binaries. OS targets are not a claim that
every binary build or architecture was tested.

### Agent and content platforms

- Copilot CLI personal-skill discovery is the supported entry point. The Python CLI
  does not depend on Copilot and can be called by another host, but that host's skill
  installation/discovery must be verified separately.
- Local files are supported directly. Public HTTP, YouTube, Teams/Stream,
  OneDrive and SharePoint discovery/download are host-side acquisition steps, not
  hidden renderer features. Use approved access, save a local file and lock its hash.
- Local MP4 delivery is implemented. OneDrive/SharePoint delivery uses an explicitly
  selected local sync folder plus host-side metadata verification.
- No automatic social publishing, permission changes, Teams posts, cloud uploads,
  Clipchamp/Premiere/Resolve project exports or voice-over generation.
- Caption sidecars: optional UTF-8 SRT (CRLF), WebVTT (LF) and Markdown (LF),
  generated beside an existing published MP4 without changing its bytes.

## Installation and invocation

Prefer a dedicated environment. Install only after accepting the dependency manifest;
the scripts never run pip, acquire credentials or download assets themselves.

PowerShell, with the actual installed skill path assigned to `$Skill`:

```powershell
py -3.12 -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r "$Skill\requirements.txt"
& .\.venv\Scripts\python.exe "$Skill\scripts\video.py" doctor
& .\.venv\Scripts\python.exe "$Skill\scripts\test_video.py" --artifacts .\test-proof
```

POSIX shell, with the actual installed skill path assigned to `SKILL`:

```bash
python3.12 -m venv .venv
.venv/bin/python -m pip install -r "$SKILL/requirements.txt"
.venv/bin/python "$SKILL/scripts/video.py" doctor
.venv/bin/python "$SKILL/scripts/test_video.py" --artifacts ./test-proof
```

Use an absolute `VIDEO_FFMPEG` executable path to override the bundled binary.
Doctor requires libx264, libass and the named video filters. FFmpeg 7.1 is the tested
Windows build; another build must pass doctor and the suite and receive its own lock.
FFprobe is not required: probe uses a decoded frame and a complete normalized decode,
and verify reads encoded metadata plus actual decoded samples.

Exact Python package versions, including schema-validation dependencies, are pinned
in `requirements.txt`. FFmpeg and platform-specific wheels are additionally identified
by the prepared lock. Never silently update a lock to accommodate changed dependencies.

## Plan fields and units

`plan.schema.json` is authoritative for shape and rejects unknown fields. The CLI
also checks relational constraints and decoded source bounds.

- `schema_version`: exactly 1.
- `fps`: integer 24, 25, 30, 50 or 60. Every source is normalized to this CFR timeline
  before source-frame cuts. Probe with the same fps.
- `inputs`: unique source ID to local file path; paths are relative to the plan, not cwd.
  `reference_input`, if present, names one of those assets for provenance.
- `original_sources`: rendered input ID to immutable SHA-256 acquired from the
  original recording. Every rendered input must be declared and match its actual
  bytes. Never declare an edited master/export as an original. The field is
  optional only for archived-plan parsing and caption-only use; prepare/render
  require it and reject legacy export-editing modes.
- `output`: explicit path, even width/height and `audio: "none"`. Delivery cannot
  alias any source or live inside the engine-owned workspace.
- `shots`: ordered; IDs unique. Each has a human-readable `intent`, an `input` ID,
  half-open `[in_frame, out_frame)`, integer output motion `frames`, and pixel
  `crop: [x,y,width,height]` in the decoded/autorotated source.
- Crop/output aspects must agree within two pixels; there is no implicit letterboxing
  or editorial crop. Media must be finite, fixed-resolution SDR; HDR/wide-gamut is rejected.
- Retiming uses an explicitly timestamped frame-index resample with nearest rounding
  and in-range endpoint lookahead. Cuts and requested output frame counts remain
  integer-defined. Speed-up may intentionally sample fewer source frames.
- `zoom: null` means complete-screen throughout. A zoom object specifies `peak`,
  normalized `center`, and integer `in_frame`, `peak_frame`, `out_frame`, `full_frame`.
  It uses a fixed smoothstep envelope: full, ease in, detail hold, ease out, full.
  The full state must return before the last motion frame.
- `pauses`: ordered, unique `after_frame` plus integer extra `frames`. The original
  frame is followed by that many identical reading frames, then the next original
  frame. The pause must be full-screen and have a fully visible resolved highlight.
  One/two/three seconds are `fps`, `2*fps`, `3*fps` extra frames.
- No fixed source names, runtime, source crop, number of shots or number of zooms
  is embedded in the renderer.
- Legacy `preserve_existing`/`reuse_mode` fields remain readable in archived v1
  recipes and caption-only plans, but cannot be admitted to prepare/render.
  Recreate every trim, graphic change and timing adjustment against the original
  recording. Preserve prior exports as review/reference evidence, never sources.

### Highlights

All geometry is in cropped-source pixels, before output scaling and camera motion.
Every highlight declares its ID, semantic label, active half-open motion-frame range,
fade length, reference rectangle and clipping viewport.

- `static`: fixed source coordinates; still follows the camera.
- `keyframes`: strictly ordered frame/rectangle pairs covering the active range.
  The initial pair agrees with `rect`; interpolation uses exact rational arithmetic
  with half-up pixel rounding.
- `template`: explicit anchor frame, texture-bearing template box, bounded search
  region, minimum confidence and maximum lost-frame budget. CPU OpenCV normalized
  cross-correlation resolves translation frame by frame. This is not semantic AI
  tracking, object recognition, automatic scale recovery or an auto-crop system.
- Low-confidence/off-viewport frames are hidden and counted. Exceeding the declared
  budget fails prepare. The agent must fix the plan rather than disguise lost tracks.
- Boxes are clipped to their declared viewport, not to a guessed whole-screen area.
  Declare a table's viewport above its fixed composer.
- Shape-only vector overlays are applied before camera motion. Their event starts
  use floor-aligned frame timestamps; no text captions are generated.
- V1 style is fixed: thin rounded mint with a dark supporting outline. A new style
  requires a versioned code/schema/test change, not an untracked command-line override.

## Files and phase boundaries

For `edit.json`, the owned workspace is `.video/edit/` beside the plan.

| Phase | Outputs | Forbidden behavior |
|---|---|---|
| validate | JSON result only | No inferred fields or edits to the plan. `--schema-only` permits checking the example without media. |
| prepare | `owner.json`, `lock.json`, `geometry.json` | No edited-export input, automatic source replacement, network calls or tolerance weakening. |
| render | Lossless motion and single-generation final-shot cache pairs, `render.json`, `staged.mp4` | No lossy intermediate processing, delivery replacement, fresh editorial choices or silent relocking. |
| verify | Full-decode and sample results in `validation.json`, encoded `review-*.png` sheets | No success on failed counts, continuity, holds, framing or highlight borders. |
| publish --reviewed | Atomically replaced delivery, bound review declaration, `artifacts.json` | No unverified bytes, changed prior delivery, guessed URLs or sharing changes. |

Prepare fingerprints source content, canonical plan, resolved geometry, renderer source,
schema, requirements, package versions, Python, OS/CPU and FFmpeg binary. Render
requires an exact match and checks again before accepting its staged result.
Cache keys are shot-specific, so an unrelated shot edit can reuse unchanged clips.
Motion caches use libx264 CRF 0 and retain pre-encode YUV420 pixels without
quantization. Reading holds are inserted from that lossless intermediate; every
final clip, paused or not, is encoded once at CRF 16. Final concatenation copies
packets. Cache receipts bind the original-source hash and lossless/single-generation
status; bytes must also match the checksum. A final cache is never an editing
input. `--rebuild` regenerates from the original recording, not a previous export.
During an explicit re-prepare, `prepare --reuse-probe` may reuse prior decoded source
metadata only when source path/hash, fps and the non-rendering toolchain agree.
Probe revision 1 is the original v1 probe algorithm; changes to it must bump that
revision. Geometry is still resolved anew and a new lock is written. Probe metadata
is hash-bound in the new lock; changed source bytes always require a fresh probe.
For zero-origin MP4/MOV inputs the engine may seek to a preceding keyframe with
preroll, retain original timestamps and anchor CFR normalization at global frame zero.
This avoids decoding an entire conference recording for every late clip/reference.
Nonzero/unknown origins use the full decode path. The suite compares this path
pixel-for-pixel with full decoding for integer-CFR, fractional-CFR and VFR fixtures.

Mutating phases take an exclusive job lease. A lease is removed only by its own
operation. An existing/stale lease blocks work: inspect its precise PID and remove
that exact file only after confirming the owner is inactive. Never kill a real app
or assume that an interrupted operation is safe to replay.
Workspace and cache-directory links are rejected. Overlay caches are created
exclusively or reused only with identical bytes; externally edited overlays are preserved.

Source/delivery paths may contain spaces. Generated filter filenames are controlled
hashes; commands are never shell-interpolated. The scripts do not recursively clean
workspaces. Preserve useful warm caches; remove only individually known owned
disposable output when appropriate.

## Verification and determinism claims

Verify decodes the complete staged MP4, checks exact count/duration/fps/size,
single silent H.264 stream, no black gaps and fast-start. It compares paused/resumed
frames to the motion cache, compares encoded full-view boundaries to the normalized
source, and checks projected rectangle edges in the actual encoded output. Review
sheets include camera phases and pause frames.

The agent must inspect semantics separately: a mathematically correct box can still
surround the wrong control. `publish --reviewed` records an agent declaration bound
to the exact verified SHA, not independent review or owner acceptance.

The suite creates its own moving UI fixture, tests static/keyframed/template
highlights, reversible zooms, exact holds/resumes and source endpoints, then renders
twice with cache reuse disabled and requires identical MP4 SHA-256 on that locked
host. It also checks stale plan/source/geometry, staged-file tampering, foreign job
ownership, existing leases, unsupported platforms and changed-delivery rejection.

Same-host repeatability is tested, not universal cross-platform binary identity.
Moving a job to another runtime requires a deliberate prepare and suite run.
Never report unrun platforms, sampled review as real-time viewing, or agent-reported
completion as independent verification.

The suite rejects missing/mismatched original-source identities and both legacy
export-editing modes. Real-media tests compare decoded lossless-motion pixels
with source/reference pixels in paused and unpaused cases, alongside full
render/verify/publish, tracking, zoom-return, frame-rate and caption regressions.

Exit codes: 0 success; 2 invalid input, missing capability, stale lock, ownership or
tool execution error; 3 failed encoded-output verification. A failure leaves delivery
unchanged. Keep and inspect the bounded JSON diagnostics.

## Optional caption export

`captions` contains `media_sha256`, `title` and ordered `cues`; optional `video_url`
is HTTPS and `speaker_briefing` supplies presenter context. Each cue uses half-open
integer `start_frame`/`end_frame`, plain `text` and optional `speaker_note`.
The cue range must fit the final edited timeline, must not overlap, lasts at least
two seconds, and allows at most two 42-character lines at 17 characters/second.
Timestamps use integer floor conversion to milliseconds; SRT uses commas and VTT
uses periods. No text markup or control characters other than one line break.

`video.py captions <plan>` checks the actual video SHA-256 and decoded frame count
and geometry, then atomically exports matching-basename `.srt`, `.vtt` and `.md`
files. No video render, audio generation, subtitle muxing or burned-in text occurs.
The job lease/owner guard still applies. A prior `captions.json` receipt authorizes
only unchanged outputs from the same video path; unknown or externally modified
sidecars are preserved. A changed video always requires an explicitly updated hash.
The receipt binds the plan, toolchain, media hash and all three exported checksums.
Same inputs produce identical sidecar bytes; the suite checks repeat export and
preservation of the original video and externally modified scripts.
