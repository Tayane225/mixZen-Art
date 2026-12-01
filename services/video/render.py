"""Beat-synchronised music-video renderer for mixZen Art.

Turns a generated song into a watchable music video using nothing but ffmpeg.
No GPU, no network, no API key, no account. Everything that moves is driven by
the beat grid the rhythm service already produces.

    python mixzen_video.py song.wav --profile rhythm.json --title "Lagos Midnight"
    python mixzen_video.py song.wav --profile rhythm.json --images a.png b.png

`--profile` is the rhythm service's JSON: {"beats": [...], "downbeats": [...],
"tempoBpm": 117.3, "label": "afrobeat"}. Without it, librosa is used as a
fallback so the renderer stays testable on its own.

Without `--images` the backdrops are generated procedurally from the palette
that the rhythm classifier's label selects. With `--images` they are yours
(AI-generated stills, album art, photos) and get the same treatment.

PERFORMANCE NOTES - measured on the target machine (i5-7200U, 2 cores):
  * `scale` must run ONCE per still, not per frame. Doing it per frame costs
    ~5x (27s vs 5s for one 15s shot). The `loop` filter after `scale` caches
    the scaled frame; the moving part is `crop`, which is nearly free.
  * `vignette` and `noise` cost roughly 0.35x realtime EACH when run per
    frame. They are baked into the still instead, where they cost nothing.
  * The `gradients` lavfi source runs at ~0.9x realtime at 720p. Never use it
    as a motion source; render ONE frame of it and pan across that.
  * Net result: ~2.1x realtime, i.e. a 3-minute video renders in ~85 seconds.
"""

from __future__ import annotations

import argparse
import json
import math
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

# --------------------------------------------------------------------------
# Palettes keyed by the style the studio reports: usually a world-rhythm family
# from the classifier, sometimes a contemporary generation preset. The claim is
# not that these are objectively correct colours for each tradition; it is that
# the video's look is DERIVED FROM THE ANALYSIS rather than picked at random,
# which is the part worth defending in a viva.
# --------------------------------------------------------------------------
PALETTES: dict[str, tuple[str, str, str]] = {
    "afrobeat":    ("0x1a0f00", "0xff8c1a", "0xffd166"),
    "samba":       ("0x0d1b2a", "0x00c2a8", "0xffe066"),
    "reggae":      ("0x04140a", "0x2fbf4f", "0xf2e205"),
    "salsa":       ("0x1c0510", "0xe63946", "0xffb703"),
    "bossa_nova":  ("0x0a1420", "0x4cc9f0", "0xf7ede2"),
    "flamenco":    ("0x1a0508", "0xd00000", "0xffba08"),
    "gnawa":       ("0x0b1026", "0x3a86ff", "0xf1c453"),
    "highlife":    ("0x14100a", "0xf4a259", "0x8cb369"),
    "cumbia":      ("0x120a1f", "0x9b5de5", "0xf15bb5"),
    "tango":       ("0x100a0a", "0xbb3e03", "0xe9d8a6"),
    "taiko":       ("0x14060a", "0xd62828", "0xf5f3f4"),
    "gamelan":     ("0x0a1410", "0x2a9d8f", "0xe9c46a"),
    "bhangra":     ("0x1a0a14", "0xff006e", "0xffbe0b"),
    "carnatic":    ("0x140f04", "0xe07a5f", "0xf2cc8f"),
    "klezmer":     ("0x0a0f1a", "0x5f6caf", "0xffd9a0"),
    "polka":       ("0x0f1014", "0x4361ee", "0xf72585"),
    "reggaeton":   ("0x090914", "0x7209b7", "0x4cc9f0"),
    "dembow":      ("0x0c0a14", "0xf72585", "0x4cc9f0"),
    "second_line": ("0x120e06", "0xffb703", "0xfb8500"),
    "makossa":     ("0x0d1408", "0x80b918", "0xffdd00"),
    # The taxonomy families below had no palette and rendered neutral. Each one
    # gets its own rather than borrowing a neighbour's: amapiano is not house
    # generically, baiao is not samba, teental is not carnatic.
    "amapiano":    ("0x0d0616", "0x7b2ff7", "0xf7c948"),
    "bikutsi":     ("0x160807", "0xe4572e", "0xffd23f"),
    "soukous":     ("0x0a1016", "0x00bbf9", "0xfee440"),
    "coupe_decale": ("0x06120b", "0xff8500", "0x90e04f"),
    "mbalax":      ("0x120906", "0xef476f", "0xffca3a"),
    "maqsum":      ("0x120d04", "0xca6702", "0x94d2bd"),
    "dabke":       ("0x0f0a12", "0xdc2f02", "0xf4f1de"),
    "baiao":       ("0x130d02", "0xe09f3e", "0xfff3b0"),
    "teental":     ("0x0e0a18", "0x5e60ce", "0xffd97d"),
    "rachenitsa":  ("0x0d0909", "0xc1121f", "0xfdf0d5"),
    # Contemporary studio presets. These are generation briefs rather than
    # classifier families, but the renderer only needs a label and a mood.
    "hip_hop":     ("0x0b0b10", "0xff6b35", "0xf7c59f"),
    "trap":        ("0x0a0612", "0x9d4edd", "0x00f5d4"),
    "rnb":         ("0x120713", "0xc9184a", "0xffccd5"),
    "afrobeats":   ("0x08140c", "0x00c853", "0xffd600"),
    "dancehall":   ("0x07140a", "0xf9c74f", "0x43aa8b"),
    "house":       ("0x080b1a", "0x3a86ff", "0xff006e"),
    "techno":      ("0x05070a", "0x00e5ff", "0xf5f5f7"),
    "drum_and_bass": ("0x050a12", "0x00b4d8", "0xffd166"),
    "pop":         ("0x160714", "0xff4d6d", "0x4cc9f0"),
    "rock":        ("0x0a0a0a", "0xd90429", "0xedf2f4"),
    "gospel":      ("0x120e04", "0xd4af37", "0xf8f4e3"),
}
DEFAULT_PALETTE = ("0x0a0a12", "0x5b8cff", "0xf5f5f7")

FONT_CANDIDATES = (
    r"C:\Windows\Fonts\seguibl.ttf",
    r"C:\Windows\Fonts\arialbd.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
)

# The fonts above cover Latin, Arabic, Cyrillic and more, but none of them
# covers CJK: a Japanese, Chinese or Korean title drawn in DejaVu comes out as
# boxes. Those titles are ordinary here — ja, ko, zh and yue are all vocal
# languages the generator sings in — so CJK titles get a CJK-capable font.
CJK_FONT_CANDIDATES = (
    r"C:\Windows\Fonts\msyhbd.ttc",
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\YuGothB.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc",
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
)

N_PROCEDURAL_CARDS = 4
XFADE = 0.6


@dataclass
class Grid:
    beats: list[float]
    downbeats: list[float]
    tempo_bpm: float
    label: str | None
    duration: float


# --------------------------------------------------------------------------
# Plumbing
# --------------------------------------------------------------------------
def find_ffmpeg() -> tuple[str, str]:
    for cand in (shutil.which("ffmpeg"), r"C:\ffmpeg\bin\ffmpeg.exe",
                 "/usr/bin/ffmpeg", "/opt/homebrew/bin/ffmpeg"):
        if cand and Path(cand).exists():
            p = Path(cand)
            return str(p), str(p.with_name("ffprobe" + p.suffix))
    raise SystemExit("ffmpeg not found. Install it or put it on PATH.")


def probe_duration(ffprobe: str, audio: Path) -> float:
    out = subprocess.run(
        [ffprobe, "-v", "error", "-show_entries", "format=duration",
         "-of", "csv=p=0", str(audio)],
        capture_output=True, text=True, check=True)
    return float(out.stdout.strip())


def load_grid(audio: Path, ffprobe: str, profile: Path | None) -> Grid:
    duration = probe_duration(ffprobe, audio)
    if profile and profile.exists():
        d = json.loads(profile.read_text(encoding="utf-8"))
        return Grid(
            beats=[float(x) for x in d["beats"]],
            downbeats=[float(x) for x in d.get("downbeats", [])],
            tempo_bpm=float(d.get("tempoBpm") or d.get("tempo_bpm") or 120.0),
            label=d.get("label"),
            duration=duration,
        )
    import librosa  # noqa: PLC0415 - fallback path only
    import numpy as np  # noqa: PLC0415
    y, sr = librosa.load(str(audio), sr=22050, mono=True)
    tempo, frames = librosa.beat.beat_track(y=y, sr=sr, units="frames")
    beats = librosa.frames_to_time(frames, sr=sr).tolist()
    return Grid(beats, beats[::4], float(np.atleast_1d(tempo)[0]), None, duration)


def escape_path(p: str) -> str:
    """Filenames inside a filtergraph need forward slashes and an escaped
    drive colon, or ffmpeg parses `C:` as the start of an option list. This
    bites on Windows for BOTH drawtext=fontfile and sendcmd=f."""
    return p.replace("\\", "/").replace(":", r"\:")


def escape_text(t: str) -> str:
    return (t.replace("\\", r"\\").replace(":", r"\:")
             .replace("'", r"\'").replace("%", r"\%"))


def _has_cjk(text: str) -> bool:
    """Whether `text` holds CJK or kana characters the default fonts cannot draw."""
    return any(
        "\u4e00" <= ch <= "\u9fff"      # CJK Unified Ideographs
        or "\u3400" <= ch <= "\u4dbf"   # CJK Extension A
        or "\u3040" <= ch <= "\u30ff"   # hiragana + katakana
        or "\uac00" <= ch <= "\ud7af"   # hangul syllables
        for ch in text
    )


def pick_font(title: str | None = None) -> str | None:
    if title and _has_cjk(title):
        return next((f for f in CJK_FONT_CANDIDATES if Path(f).exists()), None)
    return next((f for f in FONT_CANDIDATES if Path(f).exists()), None)


def even(n: float) -> int:
    """showcqt rejects odd dimensions."""
    return max(2, int(n) // 2 * 2)


# --------------------------------------------------------------------------
# The load-bearing idea: sendcmd applies filter-parameter changes at EXACT
# timestamps, so the flash lands on the measured beat instead of on a BPM
# approximation that drifts several frames out by the end of a 3-minute song.
# --------------------------------------------------------------------------
def write_sendcmd(path: Path, grid: Grid, flash: float, accent: float) -> int:
    downbeats = {round(d, 2) for d in grid.downbeats}
    lines: list[str] = []
    for b in grid.beats:
        if not 0.0 <= b <= grid.duration:
            continue
        strong = round(b, 2) in downbeats
        amt = accent if strong else flash
        decay = 0.16 if strong else 0.10
        lines += [
            f"{b:.3f} eq brightness {amt:.3f};",
            f"{b:.3f} eq saturation {1.0 + amt * 2.5:.3f};",
            f"{b + decay:.3f} eq brightness 0.0;",
            f"{b + decay:.3f} eq saturation 1.0;",
        ]
    path.write_text("\n".join(lines), encoding="utf-8")
    return len(lines) // 4


# --------------------------------------------------------------------------
# Procedural backdrops. Rendered ONCE as stills, so every expensive per-pixel
# filter (gradients, perlin, blur, vignette, grain) is paid for a single frame
# instead of 5400 of them.
# --------------------------------------------------------------------------
def make_cards(ffmpeg: str, out_dir: Path, grid: Grid, w: int, h: int) -> list[Path]:
    bg, mid, hi = PALETTES.get(grid.label or "", DEFAULT_PALETTE)
    cw, ch = int(w * 1.35), int(h * 1.35)
    orders = [(bg, mid, hi, bg), (bg, hi, mid, bg),
              (mid, bg, hi, mid), (bg, mid, bg, hi)]
    cards: list[Path] = []
    for i in range(N_PROCEDURAL_CARDS):
        dst = out_dir / f"card{i}.png"
        c0, c1, c2, c3 = orders[i % 4]
        subprocess.run([
            ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
            "-f", "lavfi", "-i",
            (f"gradients=s={cw}x{ch}:n=4:seed={7 + i * 97}:c0={c0}:c1={c1}"
             f":c2={c2}:c3={c3}:x0={cw // 8}:y0={ch // 6}"
             f":x1={cw * 7 // 8}:y1={ch * 5 // 6}"),
            "-f", "lavfi", "-i", f"perlin=s={cw}x{ch}:r=1",
            "-filter_complex",
            # perlin emits a GRAY-format stream; without these format filters
            # blend negotiates the whole graph to gray and the palette is lost.
            ("[1:v]format=gbrp,format=rgb24[nz];[0:v]format=rgb24[g];"
             "[g][nz]blend=all_mode=softlight:all_opacity=0.30,"
             "gblur=sigma=4,vignette=PI/4.2,noise=alls=7:allf=t,format=rgb24"),
            "-frames:v", "1", str(dst),
        ], check=True)
        cards.append(dst)
    return cards


# --------------------------------------------------------------------------
# Scene boundaries snapped to real downbeats, so every cut is musical.
# --------------------------------------------------------------------------
def scene_cuts(grid: Grid, n: int, min_len: float = 5.0) -> list[float]:
    if n < 2 or not grid.downbeats:
        return []
    step = grid.duration / n
    cuts: list[float] = []
    for i in range(1, n):
        cand = min(grid.downbeats, key=lambda d: abs(d - step * i))
        if cand < min_len or cand > grid.duration - min_len:
            continue
        if cuts and cand - cuts[-1] < min_len:
            continue
        cuts.append(cand)
    return cuts


def build_graph(grid: Grid, cards: list[Path], w: int, h: int, fps: int,
                cmds: Path, title: str | None, font: str | None,
                ) -> tuple[list[str], str, str]:
    _, _, hi = PALETTES.get(grid.label or "", DEFAULT_PALETTE)
    cuts = scene_cuts(grid, len(cards))
    cards = cards[: len(cuts) + 1]
    bounds = [0.0, *cuts, grid.duration]
    over = int(w * 1.30)                 # headroom to pan inside
    cqt_h = even(h * 0.16)

    inputs: list[str] = []
    for c in cards:
        inputs += ["-i", str(c)]

    parts: list[str] = []
    for i in range(len(cards)):
        span = bounds[i + 1] - bounds[i] + XFADE
        frames = max(2, int(math.ceil(span * fps)) + fps)   # 1s of slack
        sign = "+-"[i % 2]
        amp = int(w * 0.055)
        if i % 3 == 2:
            xe, ye = "(iw-ow)/2", f"(ih-oh)/2{sign}{amp}*sin(t/7)"
        else:
            xe, ye = f"(iw-ow)/2{sign}{amp}*sin(t/8)", "(ih-oh)/2"
        parts.append(
            # scale ONCE, then loop the cached frame. This is the whole trick:
            # scaling per frame is ~5x more expensive on a 2-core CPU.
            f"[{i}:v]scale={over}:-1:flags=bicubic,setsar=1,"
            f"loop=loop={frames}:size=1:start=0,fps={fps},"
            f"crop={w}:{h}:'{xe}':'{ye}'[s{i}]"
        )

    if len(cards) == 1:
        parts.append("[s0]null[bgv]")
    else:
        chain = "[s0]"
        for i in range(1, len(cards)):
            out = f"[x{i}]" if i + 1 < len(cards) else "[bgv]"
            parts.append(
                f"{chain}[s{i}]xfade=transition=fade:duration={XFADE}"
                f":offset={bounds[i] - XFADE / 2:.3f}{out}")
            chain = out

    aidx = len(cards)
    parts.append(
        f"[{aidx}:a]showcqt=s={w}x{cqt_h}:r={fps}:count=1:bar_g=3:sono_h=0"
        f":axis=0:basefreq=32.7:endfreq=10000,"
        f"format=yuva420p,colorchannelmixer=aa=0.62[cqt]")

    text = ""
    if title and font:
        f, t = escape_path(font), escape_text(title)
        sub = escape_text((grid.label or "").replace("_", " ").upper())
        fade = "if(lt(t,0.8),t/0.8,if(lt(t,6),1,max(0,1-(t-6)/1.5)))"
        text = (
            f",drawtext=fontfile='{f}':text='{t}':fontcolor=white"
            f":fontsize={int(h * 0.075)}:x={int(w * 0.06)}:y=h-{int(h * 0.30)}"
            f":shadowcolor=black@0.65:shadowx=3:shadowy=3:alpha='{fade}'")
        if sub:
            text += (
                f",drawtext=fontfile='{f}':text='{sub}':fontcolor={hi}"
                f":fontsize={int(h * 0.028)}:x={int(w * 0.06)}"
                f":y=h-{int(h * 0.22)}"
                f":shadowcolor=black@0.65:shadowx=2:shadowy=2:alpha='{fade}'")

    parts.append(
        f"[bgv][cqt]overlay=0:H-h:shortest=1,"
        f"sendcmd=f='{escape_path(str(cmds))}',"
        f"eq=brightness=0.0:saturation=1.0:contrast=1.05"
        f"{text},format=yuv420p[v]")

    return inputs, ";".join(parts), f"{aidx}:a"


def main() -> int:
    ap = argparse.ArgumentParser(description="Render a beat-synced music video.")
    ap.add_argument("audio", type=Path)
    ap.add_argument("-o", "--out", type=Path, default=Path("music_video.mp4"))
    ap.add_argument("--profile", type=Path,
                    help="rhythm-service JSON: beats/downbeats/tempoBpm/label")
    ap.add_argument("--images", type=Path, nargs="*", default=[],
                    help="stills to pan across; omit to generate them")
    ap.add_argument("--title", type=str)
    ap.add_argument("--size", default="1280x720")
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--preset", default="veryfast")
    ap.add_argument("--crf", type=int, default=23)
    ap.add_argument("--flash", type=float, default=0.10)
    ap.add_argument("--accent", type=float, default=0.20)
    ap.add_argument("--keep-temp", action="store_true")
    args = ap.parse_args()

    ffmpeg, ffprobe = find_ffmpeg()
    w, h = (even(int(x)) for x in args.size.lower().split("x"))
    grid = load_grid(args.audio, ffprobe, args.profile)

    tmp = Path(tempfile.mkdtemp(prefix="mixzen_video_"))
    cmds = tmp / "beats.cmd"
    n_flash = write_sendcmd(cmds, grid, args.flash, args.accent)

    cards = list(args.images) or make_cards(ffmpeg, tmp, grid, w, h)

    inputs, graph, amap = build_graph(
        grid, cards, w, h, args.fps, cmds, args.title, pick_font(args.title))

    print(f"[mixzen] {grid.duration:.1f}s audio | {len(grid.beats)} beats "
          f"({n_flash} flashes) | {len(grid.downbeats)} downbeats | "
          f"{grid.tempo_bpm:.1f} BPM | label={grid.label} | "
          f"{len(cards)} scenes -> {args.out}", file=sys.stderr)

    rc = subprocess.run([
        ffmpeg, "-hide_banner", "-loglevel", "error", "-stats", "-y",
        *inputs, "-i", str(args.audio),
        "-filter_complex", graph,
        "-map", "[v]", "-map", amap,
        "-c:v", "libx264", "-preset", args.preset, "-crf", str(args.crf),
        "-pix_fmt", "yuv420p", "-movflags", "+faststart",
        "-c:a", "aac", "-b:a", "192k", "-shortest", str(args.out),
    ]).returncode

    if not args.keep_temp:
        shutil.rmtree(tmp, ignore_errors=True)
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
