"""Repairs Bruce's first body scan without ElevenLabs, so it costs nothing. Needs numpy and ffmpeg.
   python3 scripts/repair-bruce.py
Reads  public/audio/bruce_body_scan_v2.mp3 and voice-check/bruce_body_scan-draft.mp3 (for line 45)
Writes public/audio/bruce_body_scan_v3.mp3
"""
import re, subprocess
import numpy as np

R = 44100
OLD = "public/audio/bruce_body_scan_v2.mp3"
DRAFT = "voice-check/bruce_body_scan-draft.mp3"
OUT = "public/audio/bruce_body_scan_v3.mp3"

# Line: [(where the pause goes, seconds into the line; how long it should be)]. Found by lining
# each line up with a reading that has clear pauses. Not always the most obvious quiet spot.
PAUSES = {
    8: [(1.21, .75)], 22: [(2.60, .75)], 29: [(1.18, .5), (2.79, .75)], 30: [(2.31, .75)],
    33: [(2.51, .75)], 34: [(1.19, .8)], 41: [(2.53, .75), (3.97, .75), (4.655, .7)],
    46: [(1.11, .7), (3.23, .75)], 54: [(.625, .7), (1.20, .7)], 56: [(3.055, .75), (4.435, .75)],
    57: [(1.77, .75), (3.04, .75)],
}
FROM_DRAFT = [45]  # "tongue" was said wrongly
# Lines that jump up in pitch, in Hz. Played very slightly slower, which lowers them with no
# stretching, so there's no echo.
HIGH = {1: 103, 4: 109, 7: 104, 24: 107, 25: 104, 29: 104, 34: 106, 46: 105, 56: 103}


def load(f):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", f, "-f", "f32le", "-ac", "1", "-ar", str(R), "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).copy()


def lines(f, x):
    log = subprocess.run(["ffmpeg", "-hide_banner", "-i", f, "-af", "silencedetect=n=-45dB:d=1.5", "-f", "null", "-"], capture_output=True, text=True).stderr
    starts = [float(v) for v in re.findall(r"silence_start: ([-\d.]+)", log)]
    ends = [float(v) for v in re.findall(r"silence_end: ([-\d.]+)", log)]
    out = list(zip(ends, [s for s in starts if s > ends[0]] + [len(x) / R]))
    assert len(out) == 64, f"{f} has {len(out)} lines, not 64"
    return [(int(a * R), int(min(b * R, len(x)))) for a, b in out]


def level(y):
    return np.sqrt((y[abs(y) > .003] ** 2).mean())


def quiet_around(y, at):
    """How far the existing quiet spot reaches either side of a point."""
    h = 110
    loud = lambda i: np.sqrt((y[max(0, i - h):i + h] ** 2).mean()) > .0056
    a = b = at
    while a > h and not loud(a): a -= h
    while b < len(y) - h and not loud(b): b += h
    return a, b


def add_pauses(y, spots):
    out, done = [], 0
    for at, length in spots:
        p = int(at * R)
        a, b = quiet_around(y, p)
        have = (b - a) / R
        # Real gap: join on silence. No gap: let the word fade out and the next one fade in.
        f_out, f_in = (int(.01 * R), int(.01 * R)) if have > .04 else (int(.07 * R), int(.03 * R))
        left, right = y[done:p].copy(), y[p:]
        left[-f_out:] *= np.cos(np.linspace(0, np.pi / 2, f_out)) ** 2
        y[p:p + f_in] = right[:f_in] * np.sin(np.linspace(0, np.pi / 2, f_in)) ** 2
        out += [left, np.zeros(int(max(0, length - have) * R), np.float32)]
        done = p
    return np.concatenate(out + [y[done:]])


def lower(y, ratio):
    n = int(len(y) / ratio)
    return np.interp(np.arange(n) * ratio, np.arange(len(y)), y).astype(np.float32)


old = load(OLD)
at = lines(OLD, old)
draft = load(DRAFT)
draft_at = lines(DRAFT, draft)
usual = np.median([level(old[a:b]) for a, b in at])

parts, end = [], 0
for n, (a, b) in enumerate(at, 1):
    a0, b0 = max(end, a - int(.05 * R)), min(len(old), b + int(.1 * R))
    parts.append(old[end:a0])
    y = old[a0:b0].copy()
    lead = (a - a0) / R
    if n in FROM_DRAFT:
        c, d = draft_at[n - 1]
        y = draft[c - int(.03 * R):d + int(.05 * R)].copy()
    if n in PAUSES:
        y = add_pauses(y, [(s + lead, length) for s, length in PAUSES[n]])
    if n in HIGH:
        y = lower(y, max(.92, 97 / HIGH[n]))
    r = level(y) / usual
    parts.append(y * (np.clip(r, .891, 1.122) / r))  # within 1 dB of the usual line
    end = b0
parts.append(old[end:])
x = np.concatenate(parts).astype(np.float32)
subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(R), "-ac", "1", "-i", "-", "-af", "alimiter=limit=0.89:level=false", "-b:a", "160k", OUT], input=x.tobytes(), check=True)
print(f"Made {OUT}: {len(x) / R:.1f} seconds")
