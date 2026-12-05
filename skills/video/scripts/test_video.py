"""Contract tests plus a real, synthetic FFmpeg render/rebuild/verify/publish test."""

import argparse
import copy
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parent))
import video

ARTIFACTS = None
PROOF = {}


def make_source(root, count=48, rate="30"):
    source = root / "recording with spaces.mp4"
    frames = []
    for n in range(count):
        image = Image.new("RGB", (320, 180), "#eeeeee")
        draw = ImageDraw.Draw(image)
        draw.rectangle((0, 0, 319, 24), fill="#334455")
        draw.text((6, 5), f"Actual frame {n:02}", fill="white")
        x = 40+2*n
        draw.rectangle((x, 60, x+59, 94), fill="#334f90", outline="black", width=2)
        draw.text((x+5, 68), "TOOL", fill="white")
        frames.append(image.tobytes())
    import subprocess
    result = subprocess.run([
        str(video.ffmpeg()), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
        "-s", "320x180", "-r", rate, "-i", "-", "-an", "-c:v", "libx264",
        "-g", "13", "-keyint_min", "13", "-sc_threshold", "0",
        "-crf", "10", "-threads:v", "1", "-pix_fmt", "yuv420p",
        "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", str(source)
    ], input=b"".join(frames), capture_output=True)
    if result.returncode:
        raise RuntimeError(result.stderr.decode(errors="replace"))
    return source


def plan_for(source="source.mp4"):
    highlight = {
        "id": "tool", "label": "Tool activity region", "mode": "static",
        "start_frame": 0, "end_frame": 24, "fade_frames": 0,
        "rect": [35, 50, 120, 55], "viewport": [0, 26, 320, 130],
    }
    first = {
        "id": "zoom", "intent": "Inspect the tool region, then return to the complete screen.",
        "input": "recording", "in_frame": 0, "out_frame": 24, "frames": 24,
        "crop": [0, 0, 320, 180],
        "zoom": {"peak": 1.2, "center": [.5, .5], "in_frame": 4,
                 "peak_frame": 8, "out_frame": 14, "full_frame": 20},
        "highlights": [highlight], "pauses": [{"after_frame": 2, "frames": 30}],
    }
    second = copy.deepcopy(first)
    second.update(id="keyframes", intent="Follow the moving tool with declared keyframes.",
                  in_frame=24, out_frame=48, zoom=None, pauses=[{"after_frame": 10, "frames": 60}])
    second["highlights"][0].update(
        mode="keyframes", rect=[86, 58, 66, 39],
        keyframes=[{"frame": 0, "rect": [86, 58, 66, 39]}, {"frame": 23, "rect": [132, 58, 66, 39]}])
    third = copy.deepcopy(first)
    third.update(id="template", intent="Follow the moving tool with a CPU template tracker.",
                 zoom=None, pauses=[{"after_frame": 10, "frames": 90}])
    third["highlights"][0].update(
        mode="template", rect=[48, 58, 66, 39],
        tracking={"anchor_frame": 5, "template": [50, 60, 60, 35],
                  "search": [0, 30, 260, 100], "min_confidence": .8, "max_lost_frames": 0})
    return {
        "schema_version": 1, "fps": 30, "inputs": {"recording": str(source)},
        "original_sources": {"recording": video.sha(source) if Path(source).is_file() else "0"*64},
        "output": {"path": "delivery.mp4", "width": 320, "height": 180, "audio": "none"},
        "shots": [first, second, third],
    }


class ContractTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="video-contract-")
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "plan.json"
        self.plan = plan_for()

    def job(self):
        video.write_json(self.path, self.plan)
        return video.Job(self.path)

    def test_strict_schema_rejects_unknown_fields(self):
        self.plan["shots"][0]["guess_crop"] = True
        with self.assertRaises(video.VideoError):
            self.job()

    def test_fractional_frame_counts_are_rejected(self):
        self.plan["shots"][0]["frames"] = 23.5
        with self.assertRaises(video.VideoError):
            self.job()

    def test_zoom_must_return_before_the_cut(self):
        self.plan["shots"][0]["zoom"]["full_frame"] = 23
        with self.assertRaises(video.VideoError):
            self.job()

    def test_pauses_cannot_freeze_a_zoomed_view(self):
        self.plan["shots"][0]["pauses"][0]["after_frame"] = 10
        with self.assertRaises(video.VideoError):
            self.job()

    def test_source_cannot_be_a_delivery_target(self):
        self.plan["output"]["path"] = "source.mp4"
        with self.assertRaises(video.VideoError):
            self.job()

    def test_keyframes_must_cover_the_active_target(self):
        self.plan["shots"][1]["highlights"][0]["keyframes"][-1]["frame"] = 20
        with self.assertRaises(video.VideoError):
            self.job()

    def test_exact_keyframe_interpolation_and_viewport_clipping(self):
        keys = [{"frame": 0, "rect": [0, 0, 20, 20]}, {"frame": 4, "rect": [6, 8, 24, 28]}]
        self.assertEqual(video.interpolated(keys, 1), [2, 2, 21, 22])
        self.assertEqual(video.clip_rect([8, 8, 20, 20], [0, 0, 16, 16]), [8, 8, 8, 8])

    def test_unowned_workspace_is_not_adopted(self):
        job = self.job()
        job.work.mkdir(parents=True)
        (job.work / "unrelated.txt").write_text("preserve")
        with self.assertRaises(video.VideoError):
            job.workspace()

    def test_existing_job_lease_is_not_removed(self):
        job = self.job()
        job.workspace()
        lease = job.work / "running.json"
        lease.write_text('{"pid": 123, "plan": "another operation"}')
        before = lease.read_bytes()
        with self.assertRaises(video.VideoError):
            job.prepare()
        self.assertEqual(lease.read_bytes(), before)

    def test_linked_cache_directory_is_not_adopted(self):
        job = self.job()
        job.workspace()
        for method in ["is_symlink", "is_junction"]:
            with self.subTest(method=method), patch.object(Path, method, lambda path: path == job.cache):
                with self.assertRaisesRegex(video.VideoError, "links"):
                    job.workspace()

    def test_overlay_cache_preserves_external_edits_and_links(self):
        shot = self.plan["shots"][0]
        geometry = [[] for _ in range(shot["frames"])]
        path = Path(self.temp.name) / "overlay.ass"
        video.write_ass(path, shot, geometry, 30)
        before = path.read_bytes()
        video.write_ass(path, shot, geometry, 30)
        self.assertEqual(path.read_bytes(), before)
        path.write_bytes(b"externally edited overlay")
        with self.assertRaisesRegex(video.VideoError, "changed"):
            video.write_ass(path, shot, geometry, 30)
        self.assertEqual(path.read_bytes(), b"externally edited overlay")
        with patch.object(Path, "is_symlink", lambda candidate: candidate == path):
            with self.assertRaisesRegex(video.VideoError, "link"):
                video.write_ass(path, shot, geometry, 30)
        self.assertEqual(path.read_bytes(), b"externally edited overlay")

    def test_unsupported_platform_fails_before_rendering(self):
        with patch.object(video.platform, "system", return_value="Unsupported"):
            with self.assertRaises(video.VideoError):
                video.toolchain()

    def test_example_obeys_the_schema(self):
        video.Job(video.ROOT / "examples" / "plan.json")

    def test_caption_timing_and_readability_are_enforced(self):
        base = copy.deepcopy(self.plan)
        base["captions"] = {"media_sha256": "0"*64, "title": "Example",
                            "cues": [{"start_frame": 0, "end_frame": 60, "text": "Read the real results."},
                                     {"start_frame": 60, "end_frame": 120, "text": "Keep approval pending."}]}
        self.plan = copy.deepcopy(base)
        self.job()
        for change in [
            {"start_frame": 30}, {"end_frame": 253}, {"end_frame": 90},
            {"text": "x"*43}, {"text": "x"*35}, {"text": "One\nTwo\nThree"}, {"text": "<b>Results</b>"},
        ]:
            with self.subTest(change=change):
                self.plan = copy.deepcopy(base)
                self.plan["captions"]["cues"][1].update(change)
                with self.assertRaises(video.VideoError):
                    self.job()


class RealMediaTests(unittest.TestCase):
    def test_sidecar_captions_preserve_video_and_export_repeatably(self):
        with tempfile.TemporaryDirectory(prefix="video-captions-") as directory:
            root = Path(directory)
            source = make_source(root, count=156)
            plan = plan_for(source)
            plan["shots"] = plan["shots"][:1]
            plan["shots"][0].update(out_frame=156, frames=156, zoom=None, pauses=[])
            delivery = root / plan["output"]["path"]
            shutil.copyfile(source, delivery)
            expected = video.sha(delivery)
            plan["captions"] = {
                "media_sha256": expected, "title": "Example narration", "video_url": "https://example.com/video",
                "cues": [{"start_frame": 31, "end_frame": 91, "text": "Read business data."},
                         {"start_frame": 91, "end_frame": 151, "text": "Keep approval pending.",
                          "speaker_note": "Distribution approval is separate."}],
            }
            path = root / "captions.json"
            video.write_json(path, plan)
            job = video.Job(path)
            first = video.export_captions(job)
            self.assertEqual(video.sha(delivery), expected)
            self.assertTrue(first["video_unchanged"])
            srt = delivery.with_suffix(".srt").read_bytes()
            self.assertIn(b"00:00:01,033 --> 00:00:03,033\r\nRead business data.", srt)
            self.assertTrue(delivery.with_suffix(".vtt").read_bytes().startswith(b"WEBVTT\n"))
            self.assertIn("[Watch the video](https://example.com/video)", delivery.with_suffix(".md").read_text())
            self.assertEqual(first["outputs"], video.export_captions(job)["outputs"])
            self.assertFalse(job.staged.exists())
            delivery.with_suffix(".md").write_text("Someone else's script.")
            with self.assertRaises(video.VideoError):
                video.export_captions(job)
            self.assertEqual(delivery.with_suffix(".md").read_text(), "Someone else's script.")
            self.assertEqual(delivery.with_suffix(".srt").read_bytes(), srt)
            delivery.write_bytes(delivery.read_bytes()+b"\0")
            with self.assertRaises(video.VideoError):
                video.export_captions(job)

    def test_original_hash_and_missing_identity_fail_closed(self):
        with tempfile.TemporaryDirectory(prefix="video-original-") as directory:
            root = Path(directory)
            source = make_source(root)
            plan = plan_for(source)
            path = root / "original.json"
            for declared in [None, {"recording": "0"*64}]:
                with self.subTest(declared=declared):
                    if declared is None:
                        plan.pop("original_sources", None)
                    else:
                        plan["original_sources"] = declared
                    video.write_json(path, plan)
                    job = video.Job(path)
                    with self.assertRaises(video.VideoError):
                        job.prepare()
                    self.assertFalse(job.staged.exists())

    def test_seeked_normalization_matches_full_decode(self):
        with tempfile.TemporaryDirectory(prefix="video-seek-") as directory:
            root = Path(directory)
            for label, rate in [("cfr", "30"), ("fractional", "30000/1001")]:
                folder = root / label
                folder.mkdir()
                source = make_source(folder, count=180, rate=rate)
                self.check_seek_equivalence(source)
            vfr = root / "variable.mp4"
            video.run([video.ffmpeg(), "-v", "error", "-y", "-i", root/"cfr"/"recording with spaces.mp4",
                       "-vf", "select='not(mod(n,3))'", "-vsync", "vfr", "-an",
                       "-c:v", "libx264", "-g", "13", "-threads:v", "1", vfr])
            self.check_seek_equivalence(vfr)

    def check_seek_equivalence(self, source):
        shot = plan_for()["shots"][0]
        shot.update(in_frame=120, out_frame=150, frames=30, zoom=None)
        options, filters = video.source_view(video.ffmpeg(), source, shot, 30)
        self.assertTrue(options)
        full = list(video.decoded_gray(video.ffmpeg(), source, video.base_filter(shot,30), 320,180,30))
        seeked = list(video.decoded_gray(video.ffmpeg(), source, filters,320,180,30,options))
        self.assertEqual(len(full), len(seeked))
        for a,b in zip(full,seeked):
            self.assertTrue(video.np.array_equal(a,b))

    def test_edited_export_modes_are_rejected(self):
        with tempfile.TemporaryDirectory(prefix="video-preserve-") as directory:
            root = Path(directory)
            source = make_source(root)
            plan = plan_for(source)
            plan["shots"] = plan["shots"][:1]
            shot = plan["shots"][0]
            shot.update(in_frame=13, out_frame=39, frames=26, zoom=None,
                        highlights=[], pauses=[], preserve_existing=True)
            path = root / "preserve.json"
            video.write_json(path, plan)
            for mode in ["copy", "reencode"]:
                with self.subTest(mode=mode):
                    shot["reuse_mode"] = mode
                    video.write_json(path, plan)
                    with self.assertRaisesRegex(video.VideoError, "Original-source-only"):
                        video.Job(path).prepare()

    def test_editable_motion_is_lossless_with_and_without_pauses(self):
        with tempfile.TemporaryDirectory(prefix="video-lossless-") as directory:
            root = Path(directory)
            source = make_source(root)
            for pauses in [[], [{"after_frame": 10, "frames": 60}]]:
                with self.subTest(pauses=pauses):
                    plan = plan_for(source)
                    plan["shots"] = plan["shots"][:1]
                    shot = plan["shots"][0]
                    shot.update(out_frame=48, frames=48, zoom=None, pauses=pauses)
                    shot["highlights"][0].update(start_frame=8, end_frame=24)
                    path = root / ("paused.json" if pauses else "motion.json")
                    video.write_json(path, plan)
                    job = video.Job(path)
                    job.prepare()
                    video.render(job)
                    receipt = json.loads((job.work/"render.json").read_text())
                    motion = receipt["shots"][0]["motion_path"]
                    def pixels(file):
                        return video.run(video.command(video.ffmpeg(), file) + [
                            "-vf", "select='eq(n,0)+eq(n,47)'", "-vsync", "0",
                            "-pix_fmt", "yuv420p", "-f", "rawvideo", "-"])
                    self.assertEqual(pixels(source), pixels(motion), "Editable intermediates must not quantize source pixels.")
                    self.assertEqual(receipt["lossy_generations"], 1)
                    self.assertTrue(video.verify(job)["passed"])

    def test_all_declared_integer_frame_rates(self):
        with tempfile.TemporaryDirectory(prefix="video-rates-") as directory:
            root = Path(directory)
            source = make_source(root)
            for fps in [24, 25, 50, 60]:
                with self.subTest(fps=fps):
                    plan = plan_for(source)
                    plan["fps"] = fps
                    plan["shots"] = plan["shots"][:1]
                    plan["shots"][0]["zoom"] = None
                    plan["shots"][0]["highlights"][0]["rect"] = [35, 50, 160, 55]
                    plan["shots"][0]["pauses"][0]["frames"] = fps
                    path = root / f"rate-{fps}.json"
                    video.write_json(path, plan)
                    job = video.Job(path)
                    job.prepare()
                    result = video.render(job)
                    self.assertEqual(result["frames"], 24+fps)
                    self.assertTrue(video.verify(job)["passed"])
            PROOF["integer_fps_tested"] = [24, 25, 30, 50, 60]

    def test_reproducible_render_tracking_holds_and_guarded_publish(self):
        with tempfile.TemporaryDirectory(prefix="video-integration-") as directory:
            root = Path(directory)
            source = make_source(root)
            path = root / "plan.json"
            video.write_json(path, plan_for(source))
            job = video.Job(path)
            prior = b"previous delivery must remain intact until publish"
            job.delivery.write_bytes(prior)
            try:
                job.prepare()
                with patch.object(video, "probe", side_effect=AssertionError("Unchanged source should reuse its verified probe")):
                    job.prepare(reuse_probe=True)
                geometry = json.loads((job.work / "geometry.json").read_text())
                self.assertEqual(geometry["template"][0][0]["rect"], [38, 58, 66, 39])
                self.assertEqual(geometry["template"][23][0]["rect"], [84, 58, 66, 39])
                slowed = copy.deepcopy(job.plan["shots"][2])
                slowed["frames"] = slowed["highlights"][0]["end_frame"] = 48
                slowed["highlights"][0]["tracking"]["anchor_frame"] = 10
                slowed_geometry = job.resolve_geometry(slowed, str(video.ffmpeg()))
                self.assertEqual(slowed_geometry[0][0]["rect"], [38, 58, 66, 39])
                self.assertEqual(slowed_geometry[-1][0]["rect"], [84, 58, 66, 39])
                first = video.render(job, rebuild=True)
                self.assertEqual(job.delivery.read_bytes(), prior)
                validation = video.verify(job)
                self.assertTrue(validation["passed"])
                self.assertEqual(first["frames"], 252)
                second = video.render(job, rebuild=True)
                self.assertEqual(first["sha256"], second["sha256"], "Uncached rerenders must be byte-identical on the locked host.")
                original_staged = job.staged.read_bytes()
                job.staged.write_bytes(original_staged+b"\0")
                with self.assertRaises(video.VideoError):
                    video.verify(job)
                job.staged.write_bytes(original_staged)
                original_intent = job.plan["shots"][0]["intent"]
                job.plan["shots"][0]["intent"] += " changed"
                with self.assertRaises(video.VideoError):
                    job.locked()
                job.plan["shots"][0]["intent"] = original_intent
                original_source = source.read_bytes()
                source.write_bytes(original_source+b"\0")
                with self.assertRaises(video.VideoError):
                    job.locked()
                source.write_bytes(original_source)
                original_geometry = (job.work / "geometry.json").read_bytes()
                (job.work / "geometry.json").write_bytes(b"{}")
                with self.assertRaises(video.VideoError):
                    job.locked()
                (job.work / "geometry.json").write_bytes(original_geometry)
                original_lock = (job.work / "lock.json").read_bytes()
                changed_lock = json.loads(original_lock)
                changed_lock["metadata"]["recording"]["width"] += 1
                video.write_json(job.work / "lock.json", changed_lock)
                with self.assertRaises(video.VideoError):
                    job.locked()
                (job.work / "lock.json").write_bytes(original_lock)
                with self.assertRaises(video.VideoError):
                    video.publish(job, reviewed=False)
                job.delivery.write_bytes(b"someone else's edit")
                with self.assertRaises(video.VideoError):
                    video.publish(job, reviewed=True)
                job.delivery.write_bytes(prior)
                published = video.publish(job, reviewed=True)
                self.assertEqual(video.sha(job.delivery), second["sha256"])
                PROOF.update({"repeated_render_sha256": first["sha256"], "frames": first["frames"],
                              "all_checks": validation["checks"], "platform": video.toolchain()["system"],
                              "machine": video.toolchain()["machine"], "python": sys.version.split()[0]})
                self.assertTrue(Path(published["manifest"]).is_file())
            finally:
                if ARTIFACTS:
                    ARTIFACTS.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(source, ARTIFACTS / source.name)
                    shutil.copy2(path, ARTIFACTS / "integration-plan.json")
                    for name in ["validation.json", "lock.json", "geometry.json"]:
                        if (job.work / name).exists():
                            shutil.copy2(job.work / name, ARTIFACTS / name)
                    for image in job.work.glob("review-*.png"):
                        shutil.copy2(image, ARTIFACTS / image.name)
                    if job.staged.exists():
                        shutil.copy2(job.staged, ARTIFACTS / "synthetic-proof.mp4")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--artifacts", type=Path)
    args = parser.parse_args()
    ARTIFACTS = args.artifacts.resolve() if args.artifacts else None
    result = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromModule(sys.modules[__name__]))
    if ARTIFACTS:
        video.write_json(ARTIFACTS / "test-results.json", {
            "tests_run": result.testsRun, "failures": len(result.failures), "errors": len(result.errors),
            "passed": result.wasSuccessful(), "reproducibility": PROOF,
            "other_operating_systems_tested": False,
        })
    raise SystemExit(0 if result.wasSuccessful() else 1)
