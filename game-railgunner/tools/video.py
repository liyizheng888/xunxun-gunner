#!/usr/bin/env python3
"""Turn the recorded playthrough (frames.jsonl.gz + meta.json) into an MP4.

- Replays the real renderer's draw commands with PIL (no canvas needed).
- Synthesises a chiptune soundtrack + SFX from the recorded game events.
- Pipes raw RGB frames straight into ffmpeg (H.264 + AAC).

Usage:
  python3 tools/video.py --ffmpeg /path/to/ffmpeg [--frames-dir output/frames] [--no-video]
"""
import argparse
import gzip
import json
import math
import os
import re
import subprocess
import sys
import wave

import numpy as np
from PIL import Image, ImageDraw, ImageFont

SR = 44100
BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_SPRITES = {}


def get_sprite(sprite_id):
    if sprite_id in _SPRITES:
        return _SPRITES[sprite_id]
    path = os.path.join(BASE, 'assets', 'sprites', f'{sprite_id}.png')
    try:
        _SPRITES[sprite_id] = Image.open(path).convert('RGBA')
    except Exception:
        _SPRITES[sprite_id] = None
    return _SPRITES[sprite_id]

CJK_FONT_CANDIDATES = [
    os.environ.get("CJK_FONT"),
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/Supplemental/Songti.ttc",
]
_FONT_CACHE = {}


def get_font(pixel_size):
    if pixel_size in _FONT_CACHE:
        return _FONT_CACHE[pixel_size]
    for path in CJK_FONT_CANDIDATES:
        if not path or not os.path.exists(path):
            continue
        for index in (1, 0, 2):
            try:
                font = ImageFont.truetype(path, pixel_size, index=index)
                _FONT_CACHE[pixel_size] = font
                return font
            except Exception:
                continue
    _FONT_CACHE[pixel_size] = None
    return None


def parse_color(value):
    """Return (r, g, b, a) with a in 0..1, honouring rgba() strings."""
    value = (value or "#000000").strip()
    if value.startswith("#"):
        h = value[1:]
        if len(h) == 3:
            h = "".join(c * 2 for c in h)
        if len(h) == 8:
            return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), int(h[6:8], 16) / 255.0)
        return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), 1.0)
    m = re.match(r"rgba?\(([^)]+)\)", value)
    if m:
        parts = [float(p) for p in m.group(1).split(",")]
        a = parts[3] if len(parts) > 3 else 1.0
        return (int(parts[0]), int(parts[1]), int(parts[2]), a)
    return (64, 255, 94, 1.0)


def blend(rgba, alpha_pct):
    a = max(0.0, min(1.0, rgba[3])) * max(0, min(100, alpha_pct)) / 100.0
    return tuple(int(c * a) for c in rgba[:3])


# ------------------------------------------------------------------ audio --

def tone(t, freq, wave_type="square", duty=0.5):
    phase = (t * freq) % 1.0
    if wave_type == "square":
        return np.where(phase < duty, 1.0, -1.0)
    if wave_type == "saw":
        return phase * 2.0 - 1.0
    if wave_type == "tri":
        return 4.0 * np.abs(phase - 0.5) - 1.0
    return np.sin(2 * np.pi * t * freq)


def add(buf, start, duration, fn, gain=1.0):
    i0 = int(start * SR)
    n = int(duration * SR)
    if i0 >= len(buf) or n <= 0:
        return
    end = min(len(buf), i0 + n)
    seg = np.linspace(0, duration, end - i0, endpoint=False)
    buf[i0:end] += fn(seg) * gain


def synth_audio(meta, duration, path):
    n = int(duration * SR)
    buf = np.zeros(n, dtype=np.float64)
    rng = np.random.default_rng(7)

    # ---- chiptune bed (132 BPM, A minor, deliberately low in the mix)
    bpm = 132.0
    beat = 60.0 / bpm
    step = beat / 4.0
    bass = [55, 0, 55, 0, 82.41, 0, 73.42, 0, 65.41, 0, 55, 0, 82.41, 0, 98, 0]
    arp = [220, 330, 440, 330, 247, 330, 494, 330, 262, 392, 523, 392, 196, 294, 392, 294]
    total_steps = int(duration / step) + 1
    for k in range(total_steps):
        t = k * step
        idx = k % 16
        if bass[idx]:
            add(buf, t, step * 0.9, lambda s, f=bass[idx]: tone(s, f, "square", 0.35) * np.exp(-6 * s), 0.10)
        if k % 2 == 0:
            add(buf, t, step * 1.4, lambda s, f=arp[idx]: tone(s, f, "tri") * np.exp(-9 * s), 0.045)
        if idx % 4 == 0:
            add(buf, t, 0.12, lambda s: np.sin(2 * np.pi * (70 - 180 * s) * s) * np.exp(-22 * s), 0.16)
        if idx % 2 == 1:
            add(buf, t, 0.03, lambda s: rng.standard_normal(len(s)) * np.exp(-60 * s), 0.05)

    # ---- SFX from the real event timeline
    def shot(s):
        f = 1500 - 9000 * s
        return (tone(s, f, "square", 0.3) * 0.6 + rng.standard_normal(len(s)) * 0.4) * np.exp(-55 * s)

    def kill(s):
        f = 420 - 1400 * s
        return (tone(s, f, "square", 0.4) * 0.7 + rng.standard_normal(len(s)) * 0.3) * np.exp(-16 * s)

    def boom(s):
        return (rng.standard_normal(len(s)) * 0.7 + np.sin(2 * np.pi * 55 * s) * 0.5) * np.exp(-7 * s)

    def hurt(s):
        return (np.sin(2 * np.pi * 85 * s) * 0.7 + rng.standard_normal(len(s)) * 0.3) * np.exp(-8 * s)

    def pickup(s):
        f = np.where(s < 0.09, 660, 990)
        return tone(s, f, "tri") * np.exp(-9 * s)

    def level(s, base):
        notes = [1.0, 1.26, 1.5, 2.0]
        seg = 0.09
        out = np.zeros(len(s))
        for i, mult in enumerate(notes):
            m = (s >= i * seg) & (s < (i + 1) * seg)
            out[m] = tone(s[m] - i * seg, base * mult, "square", 0.4) * np.exp(-10 * (s[m] - i * seg))
        return out

    def over(s):
        notes = [392, 330, 262, 196]
        seg = 0.16
        out = np.zeros(len(s))
        for i, f in enumerate(notes):
            m = (s >= i * seg) & (s < (i + 1) * seg)
            out[m] = tone(s[m] - i * seg, f, "saw") * np.exp(-4 * (s[m] - i * seg))
        return out

    def combo(s, base=520):
        notes = [1.0, 1.26, 1.5]
        seg = 0.05
        out = np.zeros(len(s))
        for i, mult in enumerate(notes):
            m = (s >= i * seg) & (s < (i + 1) * seg)
            out[m] = tone(s[m] - i * seg, base * mult, "triangle") * np.exp(-12 * (s[m] - i * seg))
        return out

    def overdrive(s):
        f = 220 + 1100 * np.minimum(1, s / 0.5)
        return tone(s, f, "saw") * np.exp(-2.2 * s)

    def medal(s):
        notes = [523, 659, 784, 1046]
        seg = 0.12
        out = np.zeros(len(s))
        for i, f in enumerate(notes):
            m = (s >= i * seg) & (s < (i + 1) * seg)
            out[m] = tone(s[m] - i * seg, f, "triangle") * np.exp(-7 * (s[m] - i * seg))
        return out

    table = {
        "shot": (0.06, shot, 0.16),
        "kill": (0.18, kill, 0.30),
        "boom": (0.5, boom, 0.34),
        "hurt": (0.35, hurt, 0.42),
        "pickup": (0.18, pickup, 0.24),
        "level": (0.4, lambda s: level(s, 523), 0.26),
        "over": (0.8, over, 0.30),
        "combo": (0.16, combo, 0.26),
        "overdrive": (0.55, overdrive, 0.30),
        "medal": (0.55, medal, 0.30),
    }
    for ev in meta["audio"]:
        spec = table.get(ev["type"])
        if not spec:
            continue
        dur, fn, gain = spec
        add(buf, ev["time"], dur, fn, gain)

    # ---- master
    fade = int(0.4 * SR)
    if len(buf) > 2 * fade:
        buf[:fade] *= np.linspace(0, 1, fade)
        buf[-fade:] *= np.linspace(1, 0, fade)
    peak = np.max(np.abs(buf)) or 1.0
    buf = buf / peak * 1.9
    buf = np.tanh(buf) * 0.95
    data = (buf * 32767).astype(np.int16)

    with wave.open(path, "wb") as fh:
        fh.setnchannels(1)
        fh.setsampwidth(2)
        fh.setframerate(SR)
        fh.writeframes(data.tobytes())
    return path


# ------------------------------------------------------------------ video --

def render_and_encode(meta, frames_path, audio_path, ffmpeg, out_path, frames_dir=None, max_frames=None):
    scale = 2
    w = meta["width"] * scale
    h = meta["height"] * scale
    fps = meta["fps"]
    palette = [parse_color(c) for c in meta["palette"]]

    cmd = [
        ffmpeg, "-y", "-loglevel", "error",
        "-f", "rawvideo", "-vcodec", "rawvideo", "-pix_fmt", "rgb24",
        "-s", f"{w}x{h}", "-r", str(fps), "-i", "pipe:0",
        "-i", audio_path,
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "19", "-preset", "medium",
        "-c:a", "aac", "-b:a", "128k", "-shortest", "-movflags", "+faststart",
        out_path,
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    if frames_dir:
        os.makedirs(frames_dir, exist_ok=True)

    count = 0
    with gzip.open(frames_path, "rt") as fh:
        for line in fh:
            if not line.strip():
                continue
            idx, ops = json.loads(line)
            img = Image.new("RGB", (w, h), (0, 0, 0))
            d = ImageDraw.Draw(img)
            for op in ops:
                code = op[0]
                if code == 0:
                    _, x, y, ww, hh, pi, a = op
                    d.rectangle([x * scale, y * scale, (x + ww) * scale, (y + hh) * scale], fill=blend(palette[pi], a))
                elif code == 4:
                    _, sprite_id, sx, sy, sw, sh, a = op
                    spr = get_sprite(sprite_id)
                    if spr is not None:
                        ww = max(1, int(round(sw * scale)))
                        hh = max(1, int(round(sh * scale)))
                        r = spr.resize((ww, hh), Image.LANCZOS)
                        if a < 100:
                            r.putalpha(r.getchannel('A').point(lambda v: int(v * a / 100)))
                        img.paste(r, (int(round(sx * scale)), int(round(sy * scale))), r)
                elif code == 3:
                    _, text, x, y, size, pi, a, align = op
                    font = get_font(max(8, int(round(size * scale))))
                    if font is not None:
                        anchor = {0: "lm", 1: "mm", 2: "rm"}.get(align, "lm")
                        d.text((x * scale, y * scale), text, font=font, fill=blend(palette[pi], a), anchor=anchor)
                elif code == 1:
                    _, pi, a, pts = op
                    d.polygon([(pts[i] * scale, pts[i + 1] * scale) for i in range(0, len(pts), 2)], fill=blend(palette[pi], a))
                else:
                    pi, a, lw, pts = op[1], op[2], op[3], op[4]
                    closed = op[5] if len(op) > 5 else 1
                    coords = [(pts[i] * scale, pts[i + 1] * scale) for i in range(0, len(pts), 2)]
                    if len(coords) < 2:
                        continue
                    d.line(coords + [coords[0]] if closed else coords, fill=blend(palette[pi], a), width=max(1, lw * scale), joint="curve")
            proc.stdin.write(img.tobytes())
            if frames_dir and idx % 30 == 0:
                img.save(os.path.join(frames_dir, f"f_{idx:05d}.png"))
            count += 1
            if count % 150 == 0:
                print(f"  {count} frames…", flush=True)
            if max_frames and count >= max_frames:
                break
    proc.stdin.close()
    code = proc.wait()
    if code != 0:
        raise SystemExit(f"ffmpeg failed with code {code}")
    return count


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default="output")
    ap.add_argument("--ffmpeg", default=os.environ.get("FFMPEG", "ffmpeg"))
    ap.add_argument("--out", default="output/railgunner-demo.mp4")
    ap.add_argument("--frames-dir", default=None)
    ap.add_argument("--max-frames", type=int, default=None)
    ap.add_argument("--audio-only", action="store_true")
    ap.add_argument("--bench", type=int, default=0, help="render N frames without encoding, print speed")
    args = ap.parse_args()

    meta = json.load(open(os.path.join(args.dir, "meta.json")))
    frames = os.path.join(args.dir, "frames.jsonl.gz")
    audio = os.path.join(args.dir, "audio.wav")
    duration = meta["stats"]["frames"] / meta["fps"]

    synth_audio(meta, duration, audio)
    print(f"audio: {audio} ({duration:.1f}s)")
    if args.audio_only:
        return

    if args.bench:
        import time
        scale = 2
        w, h = meta["width"] * scale, meta["height"] * scale
        palette = [parse_color(c) for c in meta["palette"]]
        t0 = time.time()
        with gzip.open(frames, "rt") as fh:
            for i, line in enumerate(fh):
                if i >= args.bench:
                    break
                _, ops = json.loads(line)
                img = Image.new("RGB", (w, h), (0, 0, 0))
                d = ImageDraw.Draw(img)
                for op in ops:
                    code = op[0]
                    if code == 0:
                        _, x, y, ww, hh, pi, a = op
                        d.rectangle([x * scale, y * scale, (x + ww) * scale, (y + hh) * scale], fill=blend(palette[pi], a))
                    elif code == 1:
                        _, pi, a, pts = op
                        d.polygon([(pts[k] * scale, pts[k + 1] * scale) for k in range(0, len(pts), 2)], fill=blend(palette[pi], a))
                    else:
                        _, pi, a, lw, pts = op
                        coords = [(pts[k] * scale, pts[k + 1] * scale) for k in range(0, len(pts), 2)]
                        if len(coords) >= 2:
                            d.line(coords + [coords[0]], fill=blend(palette[pi], a), width=max(1, lw * scale), joint="curve")
                if i == args.bench - 1:
                    img.save(os.path.join(args.dir, "bench-frame.png"))
        dt = time.time() - t0
        print(f"bench: {args.bench} frames in {dt:.2f}s ({args.bench / dt:.1f} fps)")
        return

    n = render_and_encode(meta, frames, audio, args.ffmpeg, args.out, args.frames_dir, args.max_frames)
    print(f"video: {args.out} ({n} frames @ {meta['fps']}fps)")


if __name__ == "__main__":
    main()
