"""Offline, plan-driven demo-video rendering. No agent or network calls."""

import argparse
import functools
import hashlib
import importlib.metadata
import io
import json
import math
import os
import platform
import re
import shutil
import struct
import subprocess
import sys
import tempfile
from fractions import Fraction
from pathlib import Path

try:
    import cv2
    import imageio_ffmpeg
    import jsonschema
    import numpy as np
    from PIL import Image, ImageDraw, ImageFont
except ImportError as exc:
    raise SystemExit(f"Missing dependency: {exc}. Install this skill's requirements.txt in a Python 3.12 environment.")

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = ROOT / "references" / "plan.schema.json"
REQUIREMENTS = ROOT / "requirements.txt"
cv2.setNumThreads(1)
cv2.ocl.setUseOpenCL(False)
cv2.setRNGSeed(0)
np.random.seed(0)


class VideoError(Exception):
    pass


class VerificationError(VideoError):
    pass


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")


def sha(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def value_sha(value):
    return hashlib.sha256(canonical(value)).hexdigest()


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, suffix=".json", delete=False) as stream:
        temp = Path(stream.name)
        stream.write(json.dumps(value, indent=2, sort_keys=True, allow_nan=False).encode("utf-8"))
    temp.replace(path)


def run(command, cwd=None):
    result = subprocess.run([str(x) for x in command], cwd=cwd, capture_output=True)
    if result.returncode:
        raise VideoError(result.stderr.decode("utf-8", errors="replace")[-4000:])
    return result.stdout


def ffmpeg():
    explicit = os.environ.get("VIDEO_FFMPEG")
    if explicit and not Path(explicit).expanduser().is_absolute():
        raise VideoError("VIDEO_FFMPEG must be an absolute executable path.")
    try:
        candidate = explicit or imageio_ffmpeg.get_ffmpeg_exe()
    except RuntimeError as exc:
        raise VideoError(str(exc)) from exc
    if not Path(candidate).is_absolute():
        candidate = shutil.which(candidate)
        if not candidate:
            raise VideoError("FFmpeg command is not resolvable on PATH.")
    path = Path(candidate).expanduser().resolve()
    if not path.is_file():
        raise VideoError(f"FFmpeg not found: {path}")
    return path


def toolchain():
    if sys.implementation.name != "cpython" or sys.version_info[:2] != (3, 12):
        raise VideoError("The supported Python runtime is CPython 3.12.")
    targets = {"Windows": {"AMD64", "x86_64"}, "Darwin": {"x86_64", "arm64"}, "Linux": {"x86_64", "aarch64"}}
    system, machine = platform.system(), platform.machine()
    if machine not in targets.get(system, set()) or (system == "Linux" and platform.libc_ver()[0] != "glibc"):
        raise VideoError("Supported targets: Windows x64, macOS x64/arm64, Linux glibc x64/arm64.")
    versions = {}
    for line in REQUIREMENTS.read_text().splitlines():
        name, wanted = line.split("==")
        versions[name] = importlib.metadata.version(name)
        if versions[name] != wanted:
            raise VideoError(f"{name}: expected {wanted}, found {versions[name]}. Use the pinned environment.")
    binary = ffmpeg()
    filters = run([binary, "-hide_banner", "-filters"]).decode(errors="replace")
    encoders = run([binary, "-hide_banner", "-encoders"]).decode(errors="replace")
    muxers = run([binary, "-hide_banner", "-muxers"]).decode(errors="replace")
    for name in ["ass", "zoompan", "fps", "trim", "tpad", "concat", "crop", "scale", "select", "blackdetect", "setpts", "settb", "split", "format"]:
        if not re.search(rf"\s{re.escape(name)}\s", filters):
            raise VideoError(f"FFmpeg lacks required filter: {name}")
    for name in ["libx264", "png", "rawvideo"]:
        if not re.search(rf"\s{re.escape(name)}\s", encoders):
            raise VideoError(f"FFmpeg lacks required encoder: {name}")
    for name in ["mp4", "rawvideo", "null", "image2pipe"]:
        if not re.search(rf"\s{re.escape(name)}\s", muxers):
            raise VideoError(f"FFmpeg lacks required muxer: {name}")
    return {
        "python": platform.python_version(), "system": system, "machine": machine,
        "os_version": platform.version(), "processor": platform.processor(), "libc": list(platform.libc_ver()),
        "packages": versions, "ffmpeg": str(binary), "ffmpeg_sha256": sha(binary),
        "ffmpeg_version": run([binary, "-version"]).decode(errors="replace").splitlines()[0],
        "engine_sha256": sha(__file__), "schema_sha256": sha(SCHEMA),
        "requirements_sha256": sha(REQUIREMENTS), "opencv_threads": 1, "opencl": False,
    }


def command(binary, source, mapped=True, input_options=None):
    args = [binary, "-hide_banner", "-loglevel", "error", "-nostdin", "-threads", "1", "-filter_threads", "1",
            "-err_detect", "explode"] + list(input_options or []) + ["-i", source]
    return args + (["-map", "0:v:0"] if mapped else []) + ["-an"]


def probe(path, fps):
    binary = ffmpeg()
    header = subprocess.run([str(binary), "-hide_banner", "-i", str(path)],
                            capture_output=True, text=True, encoding="utf-8", errors="replace").stderr
    if any(token in header for token in ["smpte2084", "arib-std-b67", "bt2020"]):
        raise VideoError("HDR/wide-gamut input is outside v1. Supply a separately verified SDR source.")
    image = Image.open(io.BytesIO(run(command(binary, path) + [
        "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"
    ])))
    result = subprocess.run(command(binary, path) + [
        "-vf", f"fps={fps}:round=near:eof_action=pass", "-progress", "pipe:1", "-nostats", "-f", "null", os.devnull
    ], capture_output=True, text=True, encoding="utf-8", errors="replace")
    counts = re.findall(r"^frame=(\d+)$", result.stdout, re.MULTILINE)
    if result.returncode or not counts:
        raise VideoError(f"Cannot decode {path}: {result.stderr[-2000:]}")
    return {"width": image.width, "height": image.height,
            "normalized_fps": fps, "normalized_frames": int(counts[-1])}


def copy_boundaries(binary, path, fps):
    result = subprocess.run([str(x) for x in [
        binary, "-hide_banner", "-loglevel", "info", "-nostdin", "-threads", "1",
        "-skip_frame", "nokey", "-i", path, "-map", "0:v:0", "-an",
        "-vf", "showinfo", "-vsync", "0", "-f", "null", os.devnull
    ]], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if result.returncode or "Video: h264" not in result.stderr or f"{fps} fps" not in result.stderr:
        raise VideoError("Preserved footage must already be H.264 at the plan's CFR.")
    base = re.search(r"config in time_base:\s*(\d+)/(\d+)", result.stderr)
    points = re.findall(r"\bn:\s*\d+\s+pts:\s*(-?\d+)\s+pts_time:.*?iskey:\s*1", result.stderr)
    if not base or not points:
        raise VideoError("Cannot establish exact preserved-footage keyframe timestamps.")
    time_base = Fraction(int(base[1]), int(base[2]))
    boundaries = {}
    for point in points:
        time = int(point)*time_base
        frame = time*fps
        nearest = round(frame)
        if abs(frame-nearest) > Fraction(1, 100):
            raise VideoError("Preserved footage keyframes do not align with the CFR frame grid.")
        microseconds = time*1_000_000
        boundaries[str(nearest)] = -(-microseconds.numerator//microseconds.denominator)
    return boundaries


def within(rect, width, height):
    x, y, w, h = rect
    return x >= 0 and y >= 0 and x+w <= width and y+h <= height


def zoom_value(shot, frame):
    z = shot["zoom"]
    if z is None:
        return 1.0
    ramp = min(1, max(0, min(
        (frame-z["in_frame"]) / (z["peak_frame"]-z["in_frame"]),
        (z["full_frame"]-frame) / (z["full_frame"]-z["out_frame"]),
    )))
    return 1 + (z["peak"]-1) * ramp*ramp*(3-2*ramp)


def base_filter(shot, fps, global_clock=False):
    x, y, w, h = shot["crop"]
    origin = ":start_time=0" if global_clock else ""
    return (
        f"fps={fps}:round=near:eof_action=pass{origin},trim=start_frame={shot['in_frame']}:end_frame={shot['out_frame']},"
        f"setpts=PTS-STARTPTS,crop={w}:{h}:{x}:{y},scale=iw:ih:in_color_matrix=auto:out_color_matrix=bt709,"
        "tpad=stop_mode=clone:stop=1,"
        f"settb=AVTB,setpts=N*{shot['frames']}/({shot['out_frame']-shot['in_frame']}*{fps}*TB),"
        f"fps={fps}:round=near:eof_action=pass,"
        f"tpad=stop_mode=clone:stop={shot['frames']},trim=end_frame={shot['frames']},"
        f"settb=expr=1/{fps},setpts=N"
    )


@functools.lru_cache(maxsize=32)
def zero_origin(binary, source, size, modified):
    result = subprocess.run([str(x) for x in command(binary, source) + [
        "-loglevel", "info", "-vf", "showinfo", "-frames:v", "1", "-vsync", "0", "-f", "null", os.devnull
    ]], capture_output=True, text=True, encoding="utf-8", errors="replace")
    start = re.search(r"Duration:.*?start:\s*(-?[\d.]+)", result.stderr)
    first = re.search(r"\bn:\s*0\s+pts:\s*(-?\d+)\s+pts_time:", result.stderr)
    return bool(result.returncode == 0 and start and first and Fraction(start[1]) == 0 and int(first[1]) == 0)


def source_view(binary, source, shot, fps):
    source = Path(source)
    info = source.stat()
    if shot["in_frame"] >= 2*fps and source.suffix.lower() in [".mp4", ".mov"] and zero_origin(str(binary), str(source), info.st_size, info.st_mtime_ns):
        seek = shot["in_frame"]*1_000_000//fps - 2_000_000
        return ["-ss", f"{seek}us", "-noaccurate_seek", "-copyts"], base_filter(shot, fps, global_clock=True)
    return [], base_filter(shot, fps)


def picture(binary, source, filters, frame, input_options=None):
    return Image.open(io.BytesIO(run(command(binary, source, input_options=input_options) + [
        "-vf", f"{filters},select='eq(n,{frame})'", "-vsync", "0", "-frames:v", "1",
        "-f", "image2pipe", "-vcodec", "png", "-"
    ]))).convert("RGB")


def decoded_gray(binary, source, filters, width, height, count, input_options=None):
    args = command(binary, source, input_options=input_options) + [
        "-vf", filters, "-vsync", "0", "-frames:v", str(count), "-pix_fmt", "gray", "-f", "rawvideo", "-"
    ]
    with tempfile.TemporaryFile() as errors:
        process = subprocess.Popen([str(x) for x in args], stdout=subprocess.PIPE, stderr=errors)
        try:
            for index in range(count):
                data = bytearray()
                while len(data) < width*height:
                    chunk = process.stdout.read(width*height-len(data))
                    if not chunk:
                        process.wait()
                        errors.seek(0)
                        detail = errors.read().decode("utf-8", errors="replace")
                        raise VideoError(f"Source ended at frame {index}/{count}, partial bytes={len(data)}, exit={process.returncode}: {detail}")
                    data.extend(chunk)
                yield np.frombuffer(data, np.uint8).reshape((height, width))
            process.stdout.close()
            if process.wait():
                errors.seek(0)
                raise VideoError(errors.read().decode(errors="replace"))
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()


def interpolated(keys, frame):
    for first, last in zip(keys, keys[1:]):
        if first["frame"] <= frame <= last["frame"]:
            ratio = Fraction(frame-first["frame"], last["frame"]-first["frame"])
            values = [Fraction(a) + ratio*(b-a) for a, b in zip(first["rect"], last["rect"])]
            return [(2*v.numerator+v.denominator)//(2*v.denominator) for v in values]
    raise VideoError("Keyframes do not cover the active highlight range.")


def clip_rect(rect, viewport):
    x, y, w, h = rect
    vx, vy, vw, vh = viewport
    left, top = max(x, vx), max(y, vy)
    right, bottom = min(x+w, vx+vw), min(y+h, vy+vh)
    return [left, top, right-left, bottom-top] if right-left >= 4 and bottom-top >= 4 else None


def exclusive(function):
    @functools.wraps(function)
    def wrapped(job, *args, **kwargs):
        job.workspace()
        lease = job.work / "running.json"
        try:
            descriptor = os.open(lease, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError as exc:
            raise VideoError("This job has a running/stale lease. Inspect its exact owner; never automatically remove it.") from exc
        token = {"pid": os.getpid(), "plan": str(job.path)}
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            json.dump(token, stream, sort_keys=True)
        try:
            return function(job, *args, **kwargs)
        finally:
            if lease.exists() and json.loads(lease.read_text()) == token:
                lease.unlink()
    return wrapped


class Job:
    def __init__(self, path):
        self.path = Path(path).expanduser().resolve()
        self.plan = json.loads(self.path.read_text(encoding="utf-8"))
        schema = json.loads(SCHEMA.read_text())
        jsonschema.Draft202012Validator.check_schema(schema)
        errors = sorted(jsonschema.Draft202012Validator(schema).iter_errors(self.plan), key=lambda e: str(e.path))
        if errors:
            raise VideoError("; ".join(f"{list(e.path)}: {e.message}" for e in errors[:5]))
        self.fps = self.plan["fps"]
        self.inputs = {name: self.resolve(path) for name, path in self.plan["inputs"].items()}
        self.delivery = self.resolve(self.plan["output"]["path"])
        self.work = self.path.parent / ".video" / self.path.stem
        self.cache = self.work / "cache"
        self.staged = self.work / "staged.mp4"
        self.validate()

    def resolve(self, value):
        path = Path(value).expanduser()
        return (path if path.is_absolute() else self.path.parent / path).resolve()

    def validate(self):
        width, height = self.plan["output"]["width"], self.plan["output"]["height"]
        if width % 2 or height % 2 or self.delivery.suffix.lower() != ".mp4":
            raise VideoError("Output must be an even-sized H.264 MP4.")
        if self.delivery in self.inputs.values():
            raise VideoError("Delivery cannot overwrite a source.")
        if self.work in self.delivery.parents or any(self.work in p.parents for p in self.inputs.values()):
            raise VideoError("Keep sources and delivery outside the engine-owned workspace.")
        if self.plan.get("reference_input") and self.plan["reference_input"] not in self.inputs:
            raise VideoError("reference_input is not in inputs.")
        ids = set()
        for s in self.plan["shots"]:
            if s["id"] in ids or s["input"] not in self.inputs:
                raise VideoError("Shot IDs must be unique and input IDs must exist.")
            ids.add(s["id"])
            if s["out_frame"] <= s["in_frame"]:
                raise VideoError("Source ranges are half-open and must be nonempty.")
            if s.get("preserve_existing") and (
                s["frames"] != s["out_frame"]-s["in_frame"] or
                s["crop"] != [0, 0, width, height]
            ):
                raise VideoError("Preserved footage must have no crop, retime, new zoom, pause or overlay.")
            cw, ch = s["crop"][2:]
            if abs(cw*height-ch*width) > max(width, height)*2:
                raise VideoError("Crop and output aspect must agree within two pixels; no implicit stretching.")
            z = s["zoom"]
            if z and not 0 <= z["in_frame"] < z["peak_frame"] <= z["out_frame"] < z["full_frame"] < s["frames"]-1:
                raise VideoError("Zoom must establish full view and return to it before the cut.")
            seen = set()
            for h in s["highlights"]:
                if h["id"] in seen or not 0 <= h["start_frame"] < h["end_frame"] <= s["frames"]:
                    raise VideoError("Highlight IDs/ranges are invalid.")
                seen.add(h["id"])
                if not within(h["viewport"], cw, ch):
                    raise VideoError("Highlight viewport must fit the crop.")
                if 2*h["fade_frames"] > h["end_frame"]-h["start_frame"]:
                    raise VideoError("Highlight fades cannot overlap.")
                if h["mode"] == "keyframes":
                    keys = h["keyframes"]
                    if keys[0]["rect"] != h["rect"] or keys[0]["frame"] > h["start_frame"] or not h["end_frame"]-1 <= keys[-1]["frame"] < s["frames"]:
                        raise VideoError("Keyframes must agree with rect and cover the active range.")
                    if any(a["frame"] >= b["frame"] for a, b in zip(keys, keys[1:])):
                        raise VideoError("Keyframe indices must be strictly increasing.")
                if h["mode"] == "template":
                    t = h["tracking"]
                    if not 0 <= t["anchor_frame"] < s["frames"] or not all(within(t[k], cw, ch) for k in ["template", "search"]):
                        raise VideoError("Tracking anchor/search lies outside the crop.")
                    tx, ty, tw, th = t["template"]
                    sx, sy, sw, sh = t["search"]
                    if not sx <= tx or not sy <= ty or tx+tw > sx+sw or ty+th > sy+sh:
                        raise VideoError("Tracking search must include its anchor template.")
            prior = -1
            for p in s["pauses"]:
                if not prior < p["after_frame"] < s["frames"] or zoom_value(s, p["after_frame"]) != 1:
                    raise VideoError("Pause frames must be unique, sorted and full-screen.")
                prior = p["after_frame"]
        if "captions" in self.plan:
            total = sum(s["frames"]+sum(p["frames"] for p in s["pauses"]) for s in self.plan["shots"])
            prior = 0
            for cue in self.plan["captions"]["cues"]:
                start, end = cue["start_frame"], cue["end_frame"]
                if not prior <= start < end <= total or end-start < 2*self.fps:
                    raise VideoError("Caption cues must be ordered, nonoverlapping, in range and at least two seconds.")
                lines = cue["text"].split("\n")
                if len(lines) > 2 or any(not line.strip() or len(line) > 42 for line in lines):
                    raise VideoError("Caption text requires one or two nonempty lines, at most 42 characters each.")
                if any(ord(c) < 32 and c != "\n" for c in cue["text"]) or any(c in cue["text"] for c in "<>"):
                    raise VideoError("Caption text must be plain text without control characters or markup.")
                if sum(map(len, lines))*self.fps > 17*(end-start):
                    raise VideoError("Caption reading speed exceeds 17 characters per second.")
                prior = end

    def workspace(self):
        for path in [self.work.parent, self.work, self.cache]:
            if path.is_symlink() or (hasattr(path, "is_junction") and path.is_junction()):
                raise VideoError("Workspace links/junctions are not supported.")
        owner = self.work / "owner.json"
        if self.work.exists() and not owner.exists() and any(self.work.iterdir()):
            raise VideoError("Refusing to adopt a nonempty, unowned workspace.")
        self.work.mkdir(parents=True, exist_ok=True)
        if owner.exists() and json.loads(owner.read_text()) != {"plan": str(self.path)}:
            raise VideoError("Workspace belongs to another plan.")
        write_json(owner, {"plan": str(self.path)})
        self.cache.mkdir(exist_ok=True)

    def facts(self):
        for path in self.inputs.values():
            if not path.is_file():
                raise VideoError(f"Input must be a regular local file: {path}")
        return {"plan": value_sha(self.plan), "toolchain": toolchain(),
                "inputs": {name: {"path": str(path), "sha256": sha(path)} for name, path in self.inputs.items()}}

    def require_original_sources(self, facts=None):
        if any(s.get("preserve_existing") for s in self.plan["shots"]):
            raise VideoError("Original-source-only rendering: rebuild from original recordings, never edited masters or exports.")
        used = {s["input"] for s in self.plan["shots"]}
        declared = self.plan.get("original_sources", {})
        if not used <= declared.keys() or not declared.keys() <= self.inputs.keys():
            raise VideoError("Declare an immutable original_sources SHA-256 for every rendered input.")
        if facts and any(declared[name] != facts["inputs"][name]["sha256"] for name in used):
            raise VideoError("Original recording SHA-256 does not match its declared acquisition identity.")

    def locked(self):
        lock = json.loads((self.work / "lock.json").read_text())
        facts = self.facts()
        self.require_original_sources(facts)
        if lock["facts"] != facts:
            raise VideoError("Stale lock: plan, sources, script or toolchain changed. Review and run prepare explicitly.")
        geometry = json.loads((self.work / "geometry.json").read_text())
        if value_sha(geometry) != lock["geometry_sha256"]:
            raise VideoError("Resolved highlight geometry changed after prepare.")
        if value_sha(lock["metadata"]) != lock.get("metadata_sha256"):
            raise VideoError("Source-probe metadata changed after prepare.")
        return lock, geometry

    @exclusive
    def prepare(self, reuse_probe=False):
        self.require_original_sources()
        self.workspace()
        facts = self.facts()
        self.require_original_sources(facts)
        prior_path = self.work / "lock.json"
        prior = json.loads(prior_path.read_text()) if reuse_probe and prior_path.exists() else None
        ignored = {"engine_sha256", "schema_sha256"}
        same_tools = prior and {
            k: v for k, v in prior["facts"]["toolchain"].items() if k not in ignored
        } == {k: v for k, v in facts["toolchain"].items() if k not in ignored}
        if prior and prior.get("metadata_sha256") and value_sha(prior["metadata"]) != prior["metadata_sha256"]:
            raise VideoError("Prior source-probe metadata changed.")
        metadata, reused = {}, []
        for name, path in self.inputs.items():
            saved = prior.get("metadata", {}).get(name, {}) if prior else {}
            compatible = (
                same_tools and prior.get("probe_revision", 1) == 1
                and prior["facts"]["inputs"].get(name) == facts["inputs"][name]
                and saved.get("normalized_fps") == self.fps
                and all(type(saved.get(k)) is int and saved[k] > 0 for k in ["width", "height", "normalized_frames"])
            )
            if compatible:
                metadata[name] = dict(saved)
                reused.append(name)
            else:
                metadata[name] = probe(path, self.fps)
        binary = facts["toolchain"]["ffmpeg"]
        geometry = {}
        for s in self.plan["shots"]:
            info = metadata[s["input"]]
            if s["out_frame"] > info["normalized_frames"] or not within(s["crop"], info["width"], info["height"]):
                raise VideoError(f"{s['id']}: source range or crop exceeds the decoded source.")
            geometry[s["id"]] = self.resolve_geometry(s, binary)
        if self.facts() != facts:
            raise VideoError("Sources or toolchain changed during prepare.")
        fingerprint = value_sha({"facts": facts, "geometry": geometry, "metadata": metadata})
        lock = {"facts": facts, "geometry_sha256": value_sha(geometry), "fingerprint": fingerprint,
                "metadata": metadata, "metadata_sha256": value_sha(metadata), "probe_revision": 1,
                "reused_input_probes": reused,
                "delivery_previous_sha256": sha(self.delivery) if self.delivery.exists() else None}
        write_json(self.work / "geometry.json", geometry)
        write_json(self.work / "lock.json", lock)
        return {"prepared": str(self.work), "fingerprint": fingerprint, "reused_input_probes": reused}

    def resolve_geometry(self, s, binary):
        positions = [[] for _ in range(s["frames"])]
        if s.get("preserve_existing"):
            return positions
        width, height = s["crop"][2:]
        source = self.inputs[s["input"]]
        options, filters = source_view(binary, source, s, self.fps)
        for h in s["highlights"]:
            t = h.get("tracking")
            template = None
            if t:
                anchor = np.asarray(picture(binary, source, filters, t["anchor_frame"], options).convert("L"))
                tx, ty, tw, th = t["template"]
                template = anchor[ty:ty+th, tx:tx+tw].copy()
                if template.size == 0 or template.std() < 5:
                    raise VideoError(f"{s['id']}/{h['id']}: blank or unusable template.")
            frames = decoded_gray(binary, source, filters, width, height, s["frames"], options) if t else [None]*s["frames"]
            lost = 0
            for n, gray in enumerate(frames):
                if not h["start_frame"] <= n < h["end_frame"]:
                    continue
                rect, confidence = list(h["rect"]), 1.0
                if t:
                    sx, sy, sw, sh = t["search"]
                    match = cv2.matchTemplate(gray[sy:sy+sh, sx:sx+sw], template, cv2.TM_CCOEFF_NORMED)
                    _, confidence, _, point = cv2.minMaxLoc(match)
                    if confidence < t["min_confidence"]:
                        lost += 1
                        continue
                    rect[0] += sx+point[0]-tx
                    rect[1] += sy+point[1]-ty
                elif h["mode"] == "keyframes":
                    rect = interpolated(h["keyframes"], n)
                rect = clip_rect(rect, h["viewport"])
                if rect is None:
                    lost += 1
                    continue
                fade = h["fade_frames"]
                opacity = min(1, (n-h["start_frame"]+1)/fade, (h["end_frame"]-n)/fade) if fade else 1
                positions[n].append({"id": h["id"], "label": h["label"], "rect": rect,
                                     "opacity": round(opacity, 6), "confidence": round(float(confidence), 6)})
            if lost > (t["max_lost_frames"] if t else 0):
                raise VideoError(f"{s['id']}/{h['id']}: {lost} lost/clipped frames exceed the declared budget.")
        for p in s["pauses"]:
            if not any(m["opacity"] >= .95 for m in positions[p["after_frame"]]):
                raise VideoError(f"{s['id']}: pause has no fully visible, confidently resolved highlight.")
        if not any(positions):
            raise VideoError(f"{s['id']}: no visible highlights.")
        return positions


def ass_timestamp(frame, fps):
    cs = frame*100//fps
    return f"{cs//360000}:{cs//6000%60:02}:{cs//100%60:02}.{cs%100:02}"


def shape(w, h):
    r = min(7, w/4, h/4)
    return (f"m {r} 0 l {w-r} 0 b {w} 0 {w} 0 {w} {r} l {w} {h-r} "
            f"b {w} {h} {w} {h} {w-r} {h} l {r} {h} b 0 {h} 0 {h} 0 {h-r} "
            f"l 0 {r} b 0 0 0 0 {r} 0")


def write_ass(path, s, geometry, fps):
    if path.is_symlink() or (hasattr(path, "is_junction") and path.is_junction()):
        raise VideoError("Overlay cache links are not supported.")
    width, height = s["crop"][2:]
    header = (
        f"[Script Info]\nScriptType: v4.00+\nPlayResX: {width}\nPlayResY: {height}\nScaledBorderAndShadow: yes\n"
        "[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
        "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        "Style: Focus,Arial,20,&HFF000000,&HFF000000,&H00CDE28F,&HFF000000,0,0,0,0,100,100,0,0,1,2,0,7,0,0,0,1\n"
        "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )
    events = []
    for frame, marks in enumerate(geometry):
        for m in marks:
            x, y, w, h = m["rect"]
            for layer, border, color, strength in [(0, 2.8, "5D6850", .7), (1, 1.5, "CDE28F", 1)]:
                alpha = round(255*(1-m["opacity"]*strength))
                tags = f"{{\\an7\\pos({x},{y})\\p1\\bord{border}\\shad0\\1a&HFF&\\3c&H{color}&\\3a&H{alpha:02X}&}}"
                events.append(f"Dialogue: {layer},{ass_timestamp(frame,fps)},{ass_timestamp(frame+1,fps)},Focus,,0,0,0,,{tags}{shape(w,h)}\n")
    data = (header+"".join(events)).encode("utf-8-sig")
    if path.exists():
        if not path.is_file() or path.read_bytes() != data:
            raise VideoError("Overlay cache changed externally; refusing to overwrite it.")
        return
    try:
        with path.open("xb") as stream:
            stream.write(data)
    except FileExistsError as exc:
        raise VideoError("Overlay cache changed during creation.") from exc


def camera_filter(s, output, fps):
    width, height = output["width"], output["height"]
    z = s["zoom"]
    if z is None:
        return f"scale={width}:{height}:flags=lanczos,setsar=1,format=yuv420p"
    ramp = (f"min(1,max(0,min((on-{z['in_frame']})/{z['peak_frame']-z['in_frame']},"
            f"({z['full_frame']}-on)/{z['full_frame']-z['out_frame']})))")
    value = f"1+({z['peak']}-1)*({ramp})*({ramp})*(3-2*({ramp}))"
    cx, cy = z["center"]
    return (f"scale={width*2}:{height*2}:flags=lanczos,zoompan=z='{value}':"
            f"x='max(0,min(iw-iw/zoom,iw*{cx}-iw/zoom/2))':"
            f"y='max(0,min(ih-ih/zoom,ih*{cy}-ih/zoom/2))':d=1:s={width}x{height}:fps={fps},"
            "setsar=1,format=yuv420p")


def encode_options(fps, frames, lossless=False):
    return ["-an", "-frames:v", frames, "-r", fps, "-c:v", "libx264", "-preset", "medium",
            "-crf", "0" if lossless else "16", "-threads:v", "1", "-map_metadata", "-1", "-map_chapters", "-1",
            "-fflags", "+bitexact", "-flags:v", "+bitexact",
            "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-movflags", "+faststart"]


def temp_mp4(directory):
    descriptor, name = tempfile.mkstemp(dir=directory, suffix=".mp4")
    os.close(descriptor)
    return Path(name)


def file_frames(binary, path, indices, width=480, height=270):
    indices = sorted(set(indices))
    expr = "+".join(f"eq(n,{n})" for n in indices)
    data = run(command(binary, path) + ["-vf", f"select='{expr}',scale={width}:{height}:flags=lanczos,format=rgb24",
               "-vsync", "0", "-frames:v", len(indices), "-f", "rawvideo", "-"])
    size = width*height*3
    if len(data) != len(indices)*size:
        raise VerificationError("Decoded sample count differs from the requested frame indices.")
    images = np.frombuffer(data, np.uint8).reshape((len(indices), height, width, 3))
    return dict(zip(indices, images))


def shifted_frame(s, frame):
    return frame + sum(p["frames"] for p in s["pauses"] if p["after_frame"] < frame)


def cached_file(path):
    receipt = path.with_suffix(".json")
    if path.exists() or receipt.exists():
        if not path.is_file() or not receipt.is_file() or sha(path) != json.loads(receipt.read_text())["sha256"]:
            raise VideoError(f"Cache integrity failure: {path}. Do not overwrite or silently reuse it.")
        return True
    return False


def save_cached(temp, path, provenance):
    temp.replace(path)
    write_json(path.with_suffix(".json"), {"sha256": sha(path), **provenance})


@exclusive
def render(job, rebuild=False):
    job.workspace()
    lock, geometry = job.locked()
    binary = lock["facts"]["toolchain"]["ffmpeg"]
    previous_receipt = job.work / "render.json"
    if job.staged.exists():
        if not previous_receipt.exists() or sha(job.staged) != json.loads(previous_receipt.read_text())["sha256"]:
            raise VideoError("Unknown or changed staged file; refusing to replace it.")
    parts, rows = [], []
    position = 0
    for s in job.plan["shots"]:
        key = value_sha({"shot": s, "geometry": geometry[s["id"]], "fps": job.fps, "output": {
            k: v for k, v in job.plan["output"].items() if k != "path"
        }, "source": lock["facts"]["inputs"][s["input"]]["sha256"], "tools": lock["facts"]["toolchain"]})
        motion = job.cache / f"{key}-motion.mp4"
        final = job.cache / f"{key}-final.mp4"
        have_motion = cached_file(motion)
        source_sha = lock["facts"]["inputs"][s["input"]]["sha256"]
        motion_provenance = {"original_source_sha256": source_sha, "lossless": True}
        final_provenance = {"original_source_sha256": source_sha, "lossy_generations": 1}
        for path, present, expected in [(motion, have_motion, motion_provenance),
                                        (final, cached_file(final), final_provenance)]:
            if present:
                saved = json.loads(path.with_suffix(".json").read_text())
                if any(saved.get(k) != v for k, v in expected.items()):
                    raise VideoError("Cache lacks matching original-source and encoding-generation provenance.")
        if rebuild or not have_motion:
            ass = job.cache / f"{key}.ass"
            write_ass(ass, s, geometry[s["id"]], job.fps)
            temp = temp_mp4(job.cache)
            try:
                options, source_filters = source_view(binary, job.inputs[s["input"]], s, job.fps)
                filters = f"{source_filters},ass={ass.name},{camera_filter(s,job.plan['output'],job.fps)}"
                run(command(binary, job.inputs[s["input"]], input_options=options) + ["-y", "-filter_threads", "1",
                    "-vf", filters] + encode_options(job.fps, s["frames"], lossless=True) + [temp], cwd=job.cache)
                save_cached(temp, motion, motion_provenance)
            finally:
                temp.unlink(missing_ok=True)
        have_final = cached_file(final)
        if rebuild or not have_final:
            temp = temp_mp4(job.cache)
            try:
                if not s["pauses"]:
                    run(command(binary, motion) + ["-y"] + encode_options(job.fps, s["frames"]) + [temp])
                else:
                    segments, cursor = [], 0
                    for p in s["pauses"]:
                        segments.append((cursor, p["after_frame"]+1, p["frames"]))
                        cursor = p["after_frame"]+1
                    if cursor < s["frames"]:
                        segments.append((cursor, s["frames"], 0))
                    labels = "".join(f"[s{i}]" for i in range(len(segments)))
                    filters = f"[0:v]split={len(segments)}{labels};"
                    for i, (start, stop, hold) in enumerate(segments):
                        filters += (f"[s{i}]trim=start_frame={start}:end_frame={stop},setpts=PTS-STARTPTS,"
                                    f"tpad=stop_mode=clone:stop={hold}[p{i}];")
                    filters += ("".join(f"[p{i}]" for i in range(len(segments))) +
                                f"concat=n={len(segments)}:v=1:a=0,settb=expr=1/{job.fps},setpts=N[out]")
                    run(command(binary, motion, mapped=False) + ["-y", "-filter_complex_threads", "1", "-filter_complex", filters,
                        "-map", "[out]"] + encode_options(job.fps, s["frames"]+sum(p["frames"] for p in s["pauses"])) + [temp])
                save_cached(temp, final, final_provenance)
            finally:
                temp.unlink(missing_ok=True)
        total = s["frames"]+sum(p["frames"] for p in s["pauses"])
        rows.append({"id": s["id"], "start_frame": position, "frames": total,
                     "motion_path": str(motion), "path": str(final), "sha256": sha(final)})
        position += total
        parts.append(final)
    concat = job.work / "concat.txt"
    concat.write_text("\n".join(f"file 'cache/{p.name}'" for p in parts), encoding="utf-8")
    temp = temp_mp4(job.work)
    try:
        run([binary, "-v", "error", "-nostdin", "-y", "-f", "concat", "-safe", "0", "-i", concat,
             "-map", "0:v:0", "-c", "copy", "-an", "-map_metadata", "-1", "-map_chapters", "-1",
             "-fflags", "+bitexact", "-movflags", "+faststart", temp], cwd=job.work)
        job.locked()
        temp.replace(job.staged)
    finally:
        temp.unlink(missing_ok=True)
    receipt = {"fingerprint": lock["fingerprint"], "sha256": sha(job.staged), "frames": position, "shots": rows,
               "source_policy": "original-only", "motion_cache_lossless": True, "lossy_generations": 1}
    write_json(previous_receipt, receipt)
    return {"staged": str(job.staged), "sha256": receipt["sha256"], "frames": position, "duration_seconds": position/job.fps}


def mean_error(a, b):
    return float(np.abs(a.astype(np.float32)-b.astype(np.float32)).mean())


def projected_rect(s, frame, rect, width=480, height=270):
    zoom = zoom_value(s, frame)
    cx, cy = s["zoom"]["center"] if s["zoom"] else (.5, .5)
    left = max(0, min(1-1/zoom, cx-.5/zoom))
    top = max(0, min(1-1/zoom, cy-.5/zoom))
    x, y, w, h = rect
    cw, ch = s["crop"][2:]
    return [round((x/cw-left)*zoom*width), round((y/ch-top)*zoom*height),
            round(((x+w)/cw-left)*zoom*width), round(((y+h)/ch-top)*zoom*height)]


def border_coverage(image, rect):
    rgb = image.astype(np.int16)
    mint = (rgb[:, :, 1]-rgb[:, :, 0] > 15) & (rgb[:, :, 2]-rgb[:, :, 0] > 10) & (rgb[:, :, 1] > 100)
    height, width = mint.shape
    x1, y1, x2, y2 = rect
    x1, y1, x2, y2 = max(3, x1), max(3, y1), min(width-3, x2), min(height-3, y2)
    if x2-x1 < 4 or y2-y1 < 4:
        return []
    return [float(v) for v in [
        mint[y1-2:y1+3, x1:x2].any(axis=0).mean(),
        mint[y2-2:y2+3, x1:x2].any(axis=0).mean(),
        mint[y1:y2, x1-2:x1+3].any(axis=1).mean(),
        mint[y1:y2, x2-2:x2+3].any(axis=1).mean(),
    ]]


def container_info(binary, path):
    metadata = subprocess.run([str(binary), "-hide_banner", "-i", str(path)],
                              capture_output=True, text=True, encoding="utf-8", errors="replace").stderr
    match = re.search(r"Duration: (\d+):(\d+):([\d.]+)", metadata)
    if not match:
        raise VerificationError("Cannot read encoded duration.")
    duration = int(match[1])*3600+int(match[2])*60+float(match[3])
    atoms = []
    with path.open("rb") as stream:
        while stream.tell() < path.stat().st_size:
            start = stream.tell()
            header = stream.read(8)
            if len(header) != 8:
                raise VerificationError("Truncated MP4 header.")
            size, kind = struct.unpack(">I4s", header)
            if size == 1:
                size = struct.unpack(">Q", stream.read(8))[0]
            if size == 0:
                size = path.stat().st_size-start
            if size < 8:
                raise VerificationError("Invalid MP4 atom size.")
            atoms.append(kind)
            stream.seek(start+size)
    return metadata, duration, b"moov" in atoms and b"mdat" in atoms and atoms.index(b"moov") < atoms.index(b"mdat")


@exclusive
def verify(job):
    lock, geometry = job.locked()
    receipt = json.loads((job.work / "render.json").read_text())
    if receipt["fingerprint"] != lock["fingerprint"] or sha(job.staged) != receipt["sha256"]:
        raise VideoError("Staged output or render receipt changed.")
    binary = lock["facts"]["toolchain"]["ffmpeg"]
    comparisons, samples = [], {}
    for s, row in zip(job.plan["shots"], receipt["shots"]):
        if row["id"] != s["id"] or sha(row["path"]) != row["sha256"] or not cached_file(Path(row["motion_path"])):
            raise VideoError("Clip cache/receipt integrity failure.")
        points = {0, s["frames"]-1, *[round((s["frames"]-1)*p) for p in [.22, .5, .78]]}
        if s["zoom"]:
            points.update(s["zoom"][name] for name in ["in_frame", "peak_frame", "out_frame", "full_frame"])
        pairs = [(row["start_frame"]+shifted_frame(s, n), n, "motion") for n in sorted(points)]
        for p in s["pauses"]:
            n, hold = p["after_frame"], p["frames"]
            frozen = row["start_frame"]+shifted_frame(s, n)
            pairs.append((frozen, n, "hold-start"))
            pairs.extend((frozen+offset, n, "hold") for offset in sorted({1, max(1, hold//2), hold}))
            if n+1 < s["frames"]:
                pairs.append((frozen+hold+1, n+1, "resume"))
        samples[s["id"]] = {"points": points, "pairs": pairs, "row": row}
        comparisons.extend((s["id"], a, b, label) for a, b, label in pairs)
    actual = file_frames(binary, job.staged, [a for _, a, _, _ in comparisons])
    continuity, boundary, highlights, pauses, review, preserved = [], [], [], [], [], []
    for s in job.plan["shots"]:
        item = samples[s["id"]]
        expected = file_frames(binary, item["row"]["motion_path"], [b for _, b, _ in item["pairs"]])
        for out, motion, label in item["pairs"]:
            continuity.append({"shot": s["id"], "kind": label, "frame": out,
                               "mean_absolute_error": round(mean_error(actual[out], expected[motion]), 5)})
        for n in sorted(item["points"]):
            out = item["row"]["start_frame"]+shifted_frame(s, n)
            review.append((s["id"], n, actual[out]))
            if s.get("preserve_existing"):
                options, source_filters = source_view(binary, job.inputs[s["input"]], s, job.fps)
                source_image = picture(binary, job.inputs[s["input"]],
                                       f"{source_filters},scale=480:270:flags=lanczos", n, options)
                preserved.append({"shot": s["id"], "frame": n,
                                  "mean_absolute_error": round(mean_error(actual[out], np.asarray(source_image)), 5),
                                  "tolerance": .05 if s.get("reuse_mode", "copy") == "copy" else 2.5})
            for mark in geometry[s["id"]][n]:
                if mark["opacity"] < .95:
                    continue
                edges = border_coverage(actual[out], projected_rect(s, n, mark["rect"]))
                highlights.append({"shot": s["id"], "frame": n, "target": mark["label"],
                                   "edge_coverage": [round(e, 4) for e in edges],
                                   "passed": bool(edges and sum(e >= .5 for e in edges) >= 3 and np.mean(edges) >= .5)})
        for n in [0, s["frames"]-1]:
            options, source_filters = source_view(binary, job.inputs[s["input"]], s, job.fps)
            expected_full = picture(binary, job.inputs[s["input"]], source_filters, n, options).resize((480, 270), Image.Resampling.LANCZOS)
            out = item["row"]["start_frame"]+shifted_frame(s, n)
            mask = np.ones((270, 480), dtype=bool)
            mask[16:-16, 16:-16] = False
            difference = np.abs(actual[out].astype(float)-np.asarray(expected_full).astype(float))[mask].mean()
            boundary.append({"shot": s["id"], "frame": n, "border_error": round(float(difference), 5)})
        for p in s["pauses"]:
            frozen = item["row"]["start_frame"]+shifted_frame(s, p["after_frame"])
            held = [a for a, b, kind in item["pairs"] if b == p["after_frame"] and kind == "hold"]
            error = max(mean_error(actual[frozen], actual[a]) for a in held)
            pauses.append({"shot": s["id"], "after_frame": p["after_frame"], "frames": p["frames"],
                           "maximum_hold_difference": round(error, 5)})
            review.append((s["id"]+" pause", p["after_frame"], actual[held[len(held)//2]]))
    decoded = subprocess.run([str(x) for x in command(binary, job.staged) + [
        "-loglevel", "info", "-vf", "blackdetect=d=0.1:pix_th=0.05",
        "-progress", "pipe:1", "-nostats", "-f", "null", os.devnull
    ]], capture_output=True, text=True, encoding="utf-8", errors="replace")
    counts = re.findall(r"^frame=(\d+)$", decoded.stdout, re.MULTILINE)
    metadata, duration, faststart = container_info(binary, job.staged)
    output = job.plan["output"]
    checks = {
        "complete_decode": decoded.returncode == 0,
        "exact_frame_count": bool(counts) and int(counts[-1]) == receipt["frames"],
        "exact_duration": abs(duration-receipt["frames"]/job.fps) <= .005,
        "format": "Video: h264" in metadata and f"{output['width']}x{output['height']}" in metadata and f"{job.fps} fps" in metadata,
        "single_silent_video_stream": "Audio:" not in metadata and len(re.findall(r"Stream #0:", metadata)) == 1,
        "web_faststart": faststart,
        "no_black_gaps": "black_start:" not in decoded.stderr,
        "motion_and_resume_continuity": all(c["mean_absolute_error"] < 2.5 for c in continuity),
        "still_frame_holds": all(p["maximum_hold_difference"] < 1 for p in pauses),
        "full_screen_boundaries": all(b["border_error"] < 8 for b in boundary),
        "rendered_highlights_follow_camera": all(h["passed"] for h in highlights),
        "highlight_in_every_shot": all(s.get("preserve_existing") or any(h["shot"] == s["id"] and h["passed"] for h in highlights) for s in job.plan["shots"]),
        "preserved_footage_matches_source": all(p["mean_absolute_error"] < p["tolerance"] for p in preserved),
    }
    sheets = []
    font = ImageFont.load_default(size=15)
    for start in range(0, len(review), 12):
        batch = review[start:start+12]
        sheet = Image.new("RGB", (1440, math.ceil(len(batch)/3)*300), "#161a1b")
        draw = ImageDraw.Draw(sheet)
        for i, (name, n, image) in enumerate(batch):
            x, y = (i%3)*480, (i//3)*300
            sheet.paste(Image.fromarray(image), (x, y))
            draw.text((x+7, y+275), f"{name[:45]} | motion frame {n}", font=font, fill="white")
        path = job.work / f"review-{start//12+1:03}.png"
        sheet.save(path)
        sheets.append(str(path))
    report = {
        "fingerprint": lock["fingerprint"], "sha256": receipt["sha256"], "frames": receipt["frames"],
        "duration_seconds": duration, "checks": checks, "passed": all(checks.values()),
        "continuity": continuity, "boundaries": boundary, "highlights": highlights, "pauses": pauses,
        "preserved": preserved,
        "review_sheets": sheets, "visual_review": "pending",
    }
    job.locked()
    if sha(job.staged) != receipt["sha256"]:
        raise VideoError("Staged output changed during verification.")
    write_json(job.work / "validation.json", report)
    if not report["passed"]:
        raise VerificationError("Verification failed. Inspect validation.json; delivery was not changed.")
    return {"passed": True, "checks": checks, "sha256": receipt["sha256"], "review_sheets": sheets}


def caption_timestamp(frame, fps, separator="."):
    milliseconds = frame*1000//fps
    hours, remainder = divmod(milliseconds, 3600000)
    minutes, remainder = divmod(remainder, 60000)
    seconds, milliseconds = divmod(remainder, 1000)
    return f"{hours:02}:{minutes:02}:{seconds:02}{separator}{milliseconds:03}"


@exclusive
def export_captions(job):
    captions = job.plan.get("captions")
    if not captions:
        raise VideoError("The plan has no captions.")
    expected = captions["media_sha256"]
    if not job.delivery.is_file() or sha(job.delivery) != expected:
        raise VideoError("Published video does not match the caption plan's media SHA-256.")
    tools = toolchain()
    info = probe(job.delivery, job.fps)
    total = sum(s["frames"]+sum(p["frames"] for p in s["pauses"]) for s in job.plan["shots"])
    if (info["normalized_frames"], info["width"], info["height"]) != (
        total, job.plan["output"]["width"], job.plan["output"]["height"]
    ):
        raise VideoError("Published video geometry or duration does not match the caption timeline.")
    srt, vtt = [], ["WEBVTT\n"]
    markdown = [
        f"# {captions['title']}\n",
        "Suggested CC narration and timed speaker script.\n",
        f"**Video:** {job.delivery.name}",
        f"**Runtime:** {caption_timestamp(total, job.fps)}",
        "**Format:** Silent video with optional sidecar captions; no voice-over or added audio.\n",
    ]
    if captions.get("video_url"):
        markdown.append(f"[Watch the video]({captions['video_url']})\n")
    markdown.append(f"**Caption files:** `{job.delivery.with_suffix('.srt').name}` and `{job.delivery.with_suffix('.vtt').name}`.\n")
    if captions.get("speaker_briefing"):
        markdown += ["## Speaker briefing\n"] + [f"- {text}" for text in captions["speaker_briefing"]]
        markdown.append("")
    markdown += ["## Timed narration\n", "Speaker cues are context for the presenter, not subtitle text.\n",
                 "| Time | CC narration | Speaker cue |", "| --- | --- | --- |"]
    for index, cue in enumerate(captions["cues"], 1):
        start, end = cue["start_frame"], cue["end_frame"]
        srt.append(f"{index}\n{caption_timestamp(start, job.fps, ',')} --> {caption_timestamp(end, job.fps, ',')}\n{cue['text']}\n")
        vtt.append(f"{caption_timestamp(start, job.fps)} --> {caption_timestamp(end, job.fps)}\n{cue['text'].replace('&', '&amp;')}\n")
        text = cue["text"].replace("|", "\\|").replace("\n", "<br>")
        note = cue.get("speaker_note", "").replace("|", "\\|").replace("\n", " ")
        markdown.append(f"| {caption_timestamp(start, job.fps)} - {caption_timestamp(end, job.fps)} | {text} | {note} |")
    markdown += ["", "## Use with the video\n",
                 "Load the SRT or WebVTT file in a player that supports external captions. Sidecars are not embedded or burned into the MP4.",
                 "The narration is suggested guidance based on the demonstrated UI, not a verbatim transcript of the original stage dialogue.\n"]
    payloads = {
        job.delivery.with_suffix(".srt"): "\n".join(srt).replace("\n", "\r\n").encode("utf-8"),
        job.delivery.with_suffix(".vtt"): "\n".join(vtt).encode("utf-8"),
        job.delivery.with_suffix(".md"): "\n".join(markdown).encode("utf-8"),
    }
    receipt_path = job.work / "captions.json"
    previous = json.loads(receipt_path.read_text()) if receipt_path.exists() else {}
    if previous and previous.get("video") != str(job.delivery):
        raise VideoError("Caption receipt belongs to another video.")
    owned = {item["uri"]: item["sha256"] for item in previous.get("outputs", [])}
    before = {}
    for path, data in payloads.items():
        if path in job.inputs.values() or path.is_symlink() or (hasattr(path, "is_junction") and path.is_junction()):
            raise VideoError("Caption output cannot replace a source or a link.")
        before[path] = sha(path) if path.exists() else None
        wanted = hashlib.sha256(data).hexdigest()
        if before[path] is not None and before[path] not in [wanted, owned.get(path.as_uri())]:
            raise VideoError("Caption output was changed externally; refusing to overwrite it.")
    for path, data in payloads.items():
        if sha(job.delivery) != expected:
            raise VideoError("Video changed during caption export.")
        wanted = hashlib.sha256(data).hexdigest()
        if before[path] == wanted:
            continue
        with tempfile.NamedTemporaryFile(dir=path.parent, suffix=path.suffix, delete=False) as stream:
            temp = Path(stream.name)
            stream.write(data)
        try:
            if (sha(path) if path.exists() else None) != before[path]:
                raise VideoError("Caption output changed during publication.")
            if sha(temp) != wanted:
                raise VerificationError("Caption output checksum mismatch.")
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)
    if sha(job.delivery) != expected:
        raise VideoError("Video changed during caption export.")
    outputs = [{"name": p.name, "uri": p.as_uri(), "kind": "file",
                "mediaType": {".srt": "application/x-subrip", ".vtt": "text/vtt", ".md": "text/markdown"}[p.suffix],
                "sha256": sha(p), "size_bytes": p.stat().st_size} for p in payloads]
    write_json(receipt_path, {"video": str(job.delivery), "media_sha256": expected, "video_unchanged": True,
                            "plan_sha256": value_sha(job.plan), "toolchain": tools, "fps": job.fps,
                            "frames": total, "cue_count": len(captions["cues"]), "outputs": outputs})
    return {"video_unchanged": True, "cue_count": len(captions["cues"]), "outputs": outputs, "receipt": str(receipt_path)}


@exclusive
def publish(job, reviewed):
    if not reviewed:
        raise VideoError("Inspect the encoded review sheets first, then explicitly pass --reviewed.")
    lock, _ = job.locked()
    report = json.loads((job.work / "validation.json").read_text())
    if not report["passed"] or report["fingerprint"] != lock["fingerprint"] or sha(job.staged) != report["sha256"]:
        raise VideoError("No current, matching, passed verification receipt.")
    current = sha(job.delivery) if job.delivery.exists() else None
    if current not in [lock["delivery_previous_sha256"], report["sha256"]]:
        raise VideoError("Delivery changed since prepare; refusing to overwrite it.")
    job.delivery.parent.mkdir(parents=True, exist_ok=True)
    temp = temp_mp4(job.delivery.parent)
    try:
        shutil.copyfile(job.staged, temp)
        if sha(temp) != report["sha256"]:
            raise VerificationError("Delivery copy checksum mismatch.")
        if (sha(job.delivery) if job.delivery.exists() else None) != current:
            raise VideoError("Delivery changed during publication.")
        temp.replace(job.delivery)
    finally:
        temp.unlink(missing_ok=True)
    report["visual_review"] = {"status": "agent-reported reviewed", "bound_sha256": report["sha256"]}
    write_json(job.work / "validation.json", report)
    artifacts = [{"name": job.delivery.name, "uri": job.delivery.as_uri(), "kind": "file",
                  "mediaType": "video/mp4", "sha256": report["sha256"]},
                 {"name": job.path.name, "uri": job.path.as_uri(), "kind": "file", "mediaType": "application/json"}]
    for path in sorted(job.work.rglob("*")):
        if path.is_file() and path.name not in ["artifacts.json", "running.json"]:
            artifacts.append({"name": str(path.relative_to(job.work)), "uri": path.as_uri(), "kind": "file"})
    manifest = job.work / "artifacts.json"
    artifacts.append({"name": manifest.name, "uri": manifest.as_uri(), "kind": "manifest", "mediaType": "application/json"})
    write_json(manifest, {"artifactsComplete": True, "artifacts": artifacts, "validation_sha256": sha(job.work/"validation.json")})
    return {"delivery": str(job.delivery), "sha256": report["sha256"], "manifest": str(manifest)}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("doctor")
    p = commands.add_parser("probe")
    p.add_argument("input", type=Path)
    p.add_argument("--fps", type=int, choices=[24, 25, 30, 50, 60], default=30)
    for action in ["validate", "prepare", "render", "verify", "publish", "captions"]:
        p = commands.add_parser(action)
        p.add_argument("plan", type=Path)
        if action == "validate":
            p.add_argument("--schema-only", action="store_true")
        if action == "render":
            p.add_argument("--rebuild", action="store_true")
        if action == "prepare":
            p.add_argument("--reuse-probe", action="store_true")
        if action == "publish":
            p.add_argument("--reviewed", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.action == "doctor":
            result = {"toolchain": toolchain(), "ffprobe_required": False, "network_required": False}
        elif args.action == "probe":
            result = probe(args.input.resolve(), args.fps)
        else:
            job = Job(args.plan)
            if args.action == "validate":
                if not args.schema_only:
                    for path in job.inputs.values():
                        if not path.is_file():
                            raise VideoError(f"Local input does not exist: {path}")
                result = {"valid": True, "shots": len(job.plan["shots"]),
                          "frames": sum(s["frames"]+sum(p["frames"] for p in s["pauses"]) for s in job.plan["shots"])}
            elif args.action == "prepare":
                result = job.prepare(args.reuse_probe)
            elif args.action == "render":
                result = render(job, args.rebuild)
            elif args.action == "verify":
                result = verify(job)
            elif args.action == "captions":
                result = export_captions(job)
            else:
                result = publish(job, args.reviewed)
        print(json.dumps(result, indent=2, sort_keys=True))
        return 0
    except (VideoError, OSError, ValueError, KeyError) as exc:
        print(json.dumps({"error": str(exc)}, sort_keys=True), file=sys.stderr)
        return 3 if isinstance(exc, VerificationError) else 2


if __name__ == "__main__":
    raise SystemExit(main())
