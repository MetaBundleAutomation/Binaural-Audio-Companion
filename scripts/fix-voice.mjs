// Fixes single lines in a finished voice recording, keeping the good lines and all the timing.
//   node scripts/fix-voice.mjs check                  (free: shows each voice called Bruce and its accent)
//   node scripts/fix-voice.mjs page                   (free: makes the listening page)
//   node scripts/fix-voice.mjs redo body 3 17         (uses credits: new takes of lines 3 and 17)
//   node scripts/fix-voice.mjs build body 3A 17C      (free: puts the chosen takes in a draft)
//   node scripts/fix-voice.mjs sample                 (uses credits: lines 28 to 36 in one go, by each Bruce)
//   node scripts/fix-voice.mjs full A                 (uses credits: the whole body scan at speed A or B)
//   node scripts/fix-voice.mjs retry 11               (uses credits: remakes the stretch with line 11 twice, keeps the better)
//   node scripts/fix-voice.mjs pick 7 12              (uses credits: three natural readings of lines 7 to 12, keeps the
//                                                      steadiest of each. "pick 1 64" makes the whole draft)
//   node scripts/fix-voice.mjs accent                 (uses credits: tests the Voice Changer on about a minute of sound)
//   node scripts/fix-voice.mjs page draft             (free: listening page for the draft body scan)
// Everything is written to voice-check/. Nothing in the app changes.
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { api, candidates, checkAccent, findVoice, describeVoices, BOX, bodyLines, spoken, MODEL, SPEEDS } from "./voice-api.mjs";

const NAME = "Bruce";
const OUT = "voice-check";
const RATE = 44100;
const TITLES = { box: "Box breathing", body: "Body scan" };
// The recordings the app uses now.
const SOURCES = { box: "public/audio/box-breathing-bruce.mp3", body: "public/audio/bruce_body_scan_v2.mp3" };
const DRAFT = path.join(OUT, "bruce_body_scan-draft.mp3");
const LINES = { box: BOX, body: bodyLines() };
// Three different tries at each line, so there is a choice.
const TAKES = {
  A: { model_id: MODEL, voice_settings: { stability: 0.7, similarity_boost: 0.75 }, context: true },
  B: { model_id: MODEL, voice_settings: { stability: 0.7, similarity_boost: 0.95 }, context: true },
  C: { model_id: "eleven_v4", voice_settings: { stability: 0.7, similarity_boost: 0.75 }, tag: "[strong Australian accent] " },
};

const ff = (args, input) => execFileSync("ffmpeg", ["-v", "error", ...args], { input, maxBuffer: 1 << 30 });
const decode = (file) => {
  const b = ff(["-i", file, "-f", "f32le", "-ac", "1", "-ar", String(RATE), "-"]);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
};
const encode = (pcm, args) =>
  ff(["-f", "f32le", "-ar", String(RATE), "-ac", "1", "-i", "-", "-b:a", "192k", ...args], Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
// Single-line takes. Redo only runs once one voice is chosen.
const takeFile = (mode, n, take) => path.join(OUT, "takes", `${mode}-${n}${take}.mp3`);

function silences(file, seconds) {
  const log = spawnSync("ffmpeg", ["-hide_banner", "-i", file, "-af", `silencedetect=n=-45dB:d=${seconds}`, "-f", "null", "-"], { encoding: "utf8" }).stderr;
  const starts = [...log.matchAll(/silence_start: ([-\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...log.matchAll(/silence_end: ([-\d.]+)/g)].map((m) => Number(m[1]));
  return { starts, ends };
}

// Where the words of each line start and stop, in samples.
function spans(mode, pcm) {
  const count = LINES[mode].length;
  let list;
  if (mode === "body") {
    const { starts, ends } = silences(SOURCES.body, 1.5);
    if (ends.length !== count) throw new Error(`Found ${ends.length} spoken parts but the script has ${count} lines`);
    const stops = starts.filter((s) => s > ends[0]);
    list = ends.map((from, i) => [from, stops[i] ?? pcm.length / RATE]);
  } else {
    const { starts, ends } = silences(SOURCES.box, 0.25);
    list = BOX.map(([cue], i) => {
      const next = BOX[i + 1]?.[0] ?? Infinity;
      const from = i === 0 ? 0 : ends.find((e) => e >= cue);
      return [from, Math.max(...starts.filter((s) => s > from && s < next))];
    });
  }
  return list.map(([a, b]) => [Math.round(a * RATE), Math.round(b * RATE)]);
}

const rms = (pcm) => Math.sqrt(pcm.reduce((t, x) => t + x * x, 0) / pcm.length);

// A new take with the quiet ends cut off and the loudness of the line it replaces.
function fittedTake(file, old) {
  const pcm = decode(file);
  const loud = (x) => Math.abs(x) > 0.006;
  const from = Math.max(0, pcm.findIndex(loud) - 400);
  const to = Math.min(pcm.length, pcm.findLastIndex(loud) + 2000);
  const cut = pcm.slice(from, to);
  const peak = cut.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  const gain = Math.min(rms(old) / rms(cut), 0.95 / peak);
  const fade = 200;
  return cut.map((x, i) => x * gain * Math.min(1, i / fade, (cut.length - 1 - i) / fade));
}

function parseLine(mode, text) {
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1 || n > LINES[mode].length) throw new Error(`"${text}" isn't a line number in ${mode}`);
  return n;
}

async function redo(mode, numbers) {
  const lines = numbers.map((n) => parseLine(mode, n));
  if (!lines.length) throw new Error("Add the line numbers to redo");
  const voice = await findVoice(NAME);
  fs.mkdirSync(path.join(OUT, "takes"), { recursive: true });
  for (const n of lines) {
    const plain = LINES[mode][n - 1][1];
    const text = mode === "body" ? spoken(plain) : plain;
    for (const [take, { context, tag = "", voice_settings, ...rest }] of Object.entries(TAKES)) {
      const file = takeFile(mode, n, take);
      if (fs.existsSync(file)) continue; // already paid for
      try {
        const res = await api(`/v1/text-to-speech/${voice.voice_id}?output_format=mp3_44100_128`, {
          ...rest,
          text: tag ? tag + text.replace(/<break[^>]*> /g, "") : text,
          voice_settings: { ...voice_settings, speed: SPEEDS[NAME] },
          ...(context && { previous_text: LINES[mode][n - 2]?.[1], next_text: LINES[mode][n]?.[1] }),
        });
        fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
        console.log(`Made line ${n}, take ${take}`);
      } catch (e) {
        console.log(`Line ${n}, take ${take} failed: ${e.message}`);
      }
    }
  }
  page();
}

function build(mode, choices) {
  const pcm = decode(SOURCES[mode]);
  const at = spans(mode, pcm);
  const chosen = new Map(choices.map((c) => {
    const [, n, take] = c.match(/^(\d+)([A-C])$/) ?? [];
    if (!n) throw new Error(`"${c}" should look like 3A`);
    const file = takeFile(mode, parseLine(mode, n), take);
    if (!fs.existsSync(file)) throw new Error(`There is no take ${c} yet`);
    return [Number(n), file];
  }));
  if (!chosen.size) throw new Error("Add the takes to use, like 3A 17C");
  const parts = [];
  let used = 0; // how much of the old recording has been copied
  for (const [n, file] of [...chosen].sort((a, b) => a[0] - b[0])) {
    const [from, to] = at[n - 1];
    const take = fittedTake(file, pcm.subarray(from, to));
    parts.push(pcm.subarray(used, from), take);
    used = to;
    if (mode === "box") { // cues must stay on the same second as the moving picture
      used = from + take.length;
      const next = at[n]?.[0] ?? pcm.length;
      if (used > next) throw new Error(`Line ${n} is too long and runs into the next cue. Choose another take`);
      if (used < to) { parts.push(new Float32Array(to - used)); used = to; }
    }
  }
  parts.push(pcm.subarray(used));
  const all = new Float32Array(parts.reduce((t, p) => t + p.length, 0));
  let i = 0;
  for (const p of parts) { all.set(p, i); i += p.length; }
  const file = path.join(OUT, path.basename(SOURCES[mode], ".mp3").replace(/_v\d+$/, "") + "-draft.mp3");
  encode(all, ["-y", file]);
  console.log(`Made ${file} (${(all.length / RATE).toFixed(2)} seconds). Listen to all of it before it goes in the app.`);
}

// ElevenLabs speeds up and slows down between passages, so each line is brought to the same
// calm pace here. atempo repeats tiny slices of the real sound; rubberband was tried first
// and made Bruce sound like he was in a bathroom.
const SYLLABLES_A_SECOND = 4.1;
const SLOWEST = 0.72; // never stretch a line further than this

const syllables = (text) => (text.toLowerCase().match(/[a-z']+/g) ?? [])
  .reduce((t, w) => t + Math.max(1, (w.replace(/(?<=[^aeiouy][^aeiouy]?)e$|(?<=[^td])ed$/, "").match(/[aeiouy]+/g) ?? []).length), 0);

// Loudness of the words only, leaving out pauses.
const voiceLevel = (pcm) => rms(pcm.filter((x) => Math.abs(x) > 0.003));

// Seconds of actual speech, leaving out pauses.
function speechTime(pcm) {
  const n = 441;
  const levels = [];
  for (let i = 0; i + n <= pcm.length; i += n) levels.push(rms(pcm.subarray(i, i + n)));
  const top = [...levels].sort((a, b) => a - b)[Math.floor(levels.length * 0.9)];
  let total = 0;
  let quiet = 0;
  for (const l of levels) {
    if (l > top * 0.05) { total += quiet > 15 ? 1 : quiet + 1; quiet = 0; } else quiet++;
  }
  return total / 100;
}

// A line with 8 or more syllables sets its own pace. A shorter one can't be measured well by
// itself, so it's judged with its two neighbours on either side.
function evenPace(clips) {
  const time = clips.map(speechTime);
  const count = LINES.body.map(([, t]) => syllables(t));
  return clips.map((clip, i) => {
    const near = count[i] >= 8 ? [i] : [i - 2, i - 1, i, i + 1, i + 2].filter((j) => j >= 0 && j < clips.length && passageOf(j) === passageOf(i));
    const sum = (list) => near.reduce((t, j) => t + list[j] * (j === i ? 2 : 1), 0);
    const tempo = Math.max(SLOWEST, Math.min(1, SYLLABLES_A_SECOND / (sum(count) / sum(time))));
    if (tempo > 0.98) return clip;
    const b = ff(["-f", "f32le", "-ar", String(RATE), "-ac", "1", "-i", "-", "-af", `atempo=${tempo}`, "-f", "f32le", "-"],
      Buffer.from(clip.buffer, clip.byteOffset, clip.byteLength));
    return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  });
}

// Several lines read in one go, so the voice stays the same person. The long pauses
// between lines are where it's cut up again; the script's own pauses are put back later.
const PASSAGE_SPEEDS = { A: 0.85, B: 0.8 };
const PASSAGES = [[1, 10], [11, 21], [22, 34], [35, 46], [47, 58], [59, 64]];

const passageOf = (i) => PASSAGES.findIndex(([a, b]) => i + 1 >= a && i + 1 <= b);

const passageFile = (voice, [first, last], take) => path.join(OUT, "takes", `${voice.voice_id}-lines-${first}-${last}${take}.mp3`);

async function passage(voice, [first, last], take, previous = [], { suffix = "", seed = 2026, speed = PASSAGE_SPEEDS[take] } = {}) {
  const file = passageFile(voice, [first, last], take + suffix);
  const idFile = file + ".id";
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const res = await api(`/v1/text-to-speech/${voice.voice_id}?output_format=mp3_44100_128`, {
      text: LINES.body.slice(first - 1, last).map(([, t]) => spoken(t)).join(' <break time="2.5s" /> '),
      model_id: MODEL,
      seed,
      voice_settings: { stability: 0.85, similarity_boost: 0.75, speed },
      ...(previous.length && { previous_request_ids: previous.slice(-3) }),
    });
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    fs.writeFileSync(idFile, res.headers.get("request-id") ?? "");
    console.log(`Made lines ${first} to ${last}, speed ${take}${suffix}`);
  }
  return { file, id: fs.existsSync(idFile) ? fs.readFileSync(idFile, "utf8") : "" };
}

// Cuts a passage at its longest pauses, one fewer than its lines. ElevenLabs doesn't keep
// exactly to the pauses it's asked for, so it stops unless those are clearly longer than
// the pauses inside lines.
function cutPassage(file, [first, last]) {
  const pcm = decode(file);
  const { starts, ends } = silences(file, 0.3);
  const length = pcm.length / RATE;
  const wanted = last - first;
  const gaps = starts.map((s, i) => [s, ends[i] ?? length])
    .filter(([a, b]) => a > 0.3 && b < length - 0.3)
    .sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]));
  const size = (g) => (g ? g[1] - g[0] : 0);
  const shortest = size(gaps[wanted - 1]);
  const next = size(gaps[wanted]);
  if (shortest < 1.2 || shortest < next * 1.25) {
    throw new Error(`Can't tell where the lines start in ${file}: pauses of ${shortest.toFixed(2)} and ${next.toFixed(2)} seconds are too alike`);
  }
  const inner = gaps.slice(0, wanted).sort((x, y) => x[0] - y[0]);
  const from = [0, ...inner.map(([, b]) => b)];
  const to = [...inner.map(([a]) => a), length];
  return from.map((a, i) => {
    const part = pcm.slice(Math.round(a * RATE), Math.round(to[i] * RATE));
    const loud = (x) => Math.abs(x) > 0.003;
    const cut = part.slice(Math.max(0, part.findIndex(loud) - 400), part.findLastIndex(loud) + 3000);
    return cut.map((x, j) => x * Math.min(1, j / 200, (cut.length - 1 - j) / 200));
  });
}

// The same loudness as the app's recordings, because the louder of two voices always seems better.
function matched(file) {
  const log = spawnSync("ffmpeg", ["-hide_banner", "-i", file, "-af", "ebur128", "-f", "null", "-"], { encoding: "utf8" }).stderr;
  const now = Number(log.match(/Summary:[\s\S]*?I:\s+(-?[\d.]+) LUFS/)[1]);
  return ff(["-i", file, "-af", `volume=${-18.8 - now}dB,alimiter=limit=0.95:level=false`, "-ar", String(RATE), "-b:a", "192k", "-f", "mp3", "-"]);
}

async function sample() {
  const range = [28, 36];
  const voices = await candidates(NAME);
  if (!voices.length) throw new Error(`No voice called ${NAME} in My Voices`);
  voices.forEach((v) => checkAccent(NAME, v)); // all checked before anything is paid for
  const pcm = decode(SOURCES.body);
  const at = spans("body", pcm);
  const clips = [["Now in the app", encode(pcm.subarray(at[range[0] - 1][0], at[range[1] - 1][1]), ["-f", "mp3", "-"])]];
  for (const [i, voice] of voices.entries()) {
    const { file } = await passage(voice, range, "A");
    clips.push([`Bruce ${i + 1}: ${voice.description?.split(".")[0] ?? voice.name}`, matched(file)]);
  }
  const file = path.join(OUT, "sample.html");
  fs.writeFileSync(file, `<!doctype html><html lang="en-AU"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Bruce sample</title>
<style>body{font:18px/1.5 system-ui,sans-serif;max-width:640px;margin:auto;padding:24px 16px;color:#17302b}audio{width:100%}</style>
<h1>Bruce sample</h1><p>Lines 28 to 36. The pauses between lines are shorter here than in the finished scan.</p>` +
    clips.map(([t, b]) => `<h2>${t}</h2><audio controls src="data:audio/mpeg;base64,${b.toString("base64")}"></audio>`).join("") + "</html>");
  console.log(`Made ${file}`);
}

// The voice every line should match: a natural pace (Les: calm, but not slow) and Bruce's usual pitch. Each line is read
// three times and the nearest reading is kept as it is. Stretching lines to an even pace was
// tried first, and the differences between neighbouring lines could be heard.
const CALM = { pace: 4.2, pitch: 88, speed: 0.9, readings: [1, 2, 3] };

// The middle pitch of the voice in Hz.
function pitchOf(pcm) {
  const step = 4;
  const rate = RATE / step;
  const x = new Float32Array(Math.floor(pcm.length / step));
  for (let i = 0; i < x.length; i++) x[i] = (pcm[i * 4] + pcm[i * 4 + 1] + pcm[i * 4 + 2] + pcm[i * 4 + 3]) / 4;
  const size = 512;
  const loud = rms(x) * 0.7;
  const found = [];
  for (let at = 0; at + size * 2 <= x.length; at += 256) {
    let power = 0;
    for (let i = 0; i < size; i++) power += x[at + i] ** 2;
    if (Math.sqrt(power / size) < loud) continue;
    let best = 0;
    let lag = 0;
    for (let l = Math.floor(rate / 200); l <= rate / 60; l++) {
      let same = 0;
      let other = 0;
      for (let i = 0; i < size; i++) { same += x[at + i] * x[at + i + l]; other += x[at + i + l] ** 2; }
      const match = same / Math.sqrt(power * other + 1e-9);
      if (match > best) { best = match; lag = l; }
    }
    if (best > 0.6) found.push(rate / lag);
  }
  return found.sort((a, b) => a - b)[Math.floor(found.length / 2)] ?? 0;
}

function trimmed(file) {
  const pcm = decode(file);
  const loud = (x) => Math.abs(x) > 0.003;
  const cut = pcm.slice(Math.max(0, pcm.findIndex(loud) - 400), pcm.findLastIndex(loud) + 3000);
  return cut.map((x, j) => x * Math.min(1, j / 200, (cut.length - 1 - j) / 200));
}

async function pick(from, to) {
  const first = parseLine("body", from);
  const last = parseLine("body", to);
  if (last < first) throw new Error("Give the first line, then the last");
  const voice = await findVoice(NAME);
  fs.mkdirSync(path.join(OUT, "takes"), { recursive: true });
  let clips = [];
  for (let n = first; n <= last; n++) {
    const text = LINES.body[n - 1][1];
    const count = syllables(text);
    const readings = [];
    for (const seed of CALM.readings) {
      const file = path.join(OUT, "takes", `${voice.voice_id}-line-${n}-${seed}.mp3`);
      if (!fs.existsSync(file)) {
        const res = await api(`/v1/text-to-speech/${voice.voice_id}?output_format=mp3_44100_128`, {
          text: spoken(text),
          previous_text: LINES.body[n - 2]?.[1],
          next_text: LINES.body[n]?.[1],
          model_id: MODEL,
          seed,
          voice_settings: { stability: 0.85, similarity_boost: 0.75, speed: CALM.speed },
        });
        fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      }
      const clip = trimmed(file);
      const pace = count / speechTime(clip);
      const pitch = pitchOf(clip);
      // Too fast is worse than too slow. A very short line's pace means little.
      const paceOff = (pace > CALM.pace ? 1.5 : 1) * Math.abs(pace - CALM.pace) / 0.4;
      readings.push({ seed, clip, pace, pitch, off: paceOff * (count >= 8 ? 1 : 0.4) + Math.abs(pitch - CALM.pitch) / 4 });
    }
    const best = readings.sort((a, b) => a.off - b.off)[0];
    console.log(`Line ${n}: kept reading ${best.seed}, ${best.pace.toFixed(1)} syllables a second, pitch ${best.pitch.toFixed(0)}${best.off > 3 ? "  <- check this one" : ""}`);
    clips.push(best.clip);
  }
  const file = first === 1 && last === LINES.body.length ? DRAFT : path.join(OUT, `lines-${first}-${last}.mp3`);
  assemble(clips, first, file);
  if (file === DRAFT) page(DRAFT);
}

// Puts lines together with the pauses from the recording in the app, at its loudness.
function assemble(clips, first, file) {
  // Lines more than 1 dB louder or quieter than the usual one are brought back to within 1 dB.
  const usual = clips.map(voiceLevel).sort((a, b) => a - b)[Math.floor(clips.length / 2)];
  const even = clips.map((c) => {
    const ratio = voiceLevel(c) / usual;
    const g = Math.min(1.122, Math.max(0.891, ratio)) / ratio;
    return g === 1 ? c : c.map((x) => x * g);
  });
  const old = decode(SOURCES.body);
  const at = spans("body", old);
  const join = (list) => { const out = new Float32Array(list.reduce((t, p) => t + p.length, 0)); let i = 0; for (const p of list) { out.set(p, i); i += p.length; } return out; };
  // One loudness change for everything, so the lines keep their natural balance.
  const speech = join(even);
  const gain = rms(join(at.map(([a, b]) => old.subarray(a, b)))) / rms(speech);
  const all = join(even.flatMap((c, i) => [new Float32Array(i === 0 && first > 1 ? RATE / 2 : at[first - 1 + i][0] - (at[first - 2 + i]?.[1] ?? 0)), c.map((x) => x * gain)]));
  encode(all, ["-af", "alimiter=limit=0.89:level=false", "-y", file]); // softens rare loud peaks
  console.log(`Made ${file} (${(all.length / RATE).toFixed(1)} seconds)`);
}

// Remakes one stretch of the body scan more slowly, twice, and keeps the more even one.
async function retry(text) {
  const n = parseLine("body", text);
  const which = passageOf(n - 1);
  const range = PASSAGES[which];
  const voice = await findVoice(NAME);
  const main = passageFile(voice, range, "A");
  const previous = PASSAGES.slice(0, which).map((r) => passageFile(voice, r, "A") + ".id")
    .filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, "utf8")).filter(Boolean);
  const tries = [];
  for (const seed of [1, 2]) {
    const { file } = await passage(voice, range, "A", previous, { suffix: `-try${seed}`, seed, speed: 0.75 });
    try {
      const paces = cutPassage(file, range).map((c, i) => [syllables(LINES.body[range[0] - 1 + i][1]), speechTime(c)])
        .filter(([count]) => count >= 8).map(([count, time]) => count / time);
      const off = Math.max(...paces.map((p) => p - SYLLABLES_A_SECOND));
      console.log(`  try ${seed}: ${Math.min(...paces).toFixed(1)} to ${Math.max(...paces).toFixed(1)} syllables a second (aim ${SYLLABLES_A_SECOND})`);
      tries.push([off, file]);
    } catch (e) {
      console.log(`  try ${seed} can't be used: ${e.message}`);
    }
  }
  if (!tries.length) throw new Error("Neither try could be used. The draft hasn't changed");
  const best = tries.sort((a, b) => a[0] - b[0])[0][1];
  const original = main.replace(/\.mp3$/, "-original.mp3");
  if (fs.existsSync(main) && !fs.existsSync(original)) fs.copyFileSync(main, original);
  fs.copyFileSync(best, main);
  fs.copyFileSync(best + ".id", main + ".id");
  console.log(`Kept ${path.basename(best)}`);
  await full("A");
}

async function full(take) {
  if (!PASSAGE_SPEEDS[take]) throw new Error("Add A or B, whichever sample was better");
  const voice = await findVoice(NAME);
  const ids = [];
  let clips = [];
  for (const range of PASSAGES) {
    const { file, id } = await passage(voice, range, take, ids);
    if (id) ids.push(id);
    clips.push(...cutPassage(file, range));
  }
  clips = evenPace(clips);
  assemble(clips, 1, DRAFT);
  page(DRAFT);
}

function page(bodySource) {
  if (bodySource) SOURCES.body = bodySource;
  const sound = (b) => `data:audio/mpeg;base64,${b.toString("base64")}`;
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  let rows = "";
  for (const mode of ["box", "body"]) {
    const pcm = decode(SOURCES[mode]);
    rows += `<h2>${TITLES[mode]}</h2>`;
    spans(mode, pcm).forEach(([from, to], i) => {
      const n = i + 1;
      const clip = encode(pcm.subarray(Math.max(0, from - 3000), Math.min(pcm.length, to + 6000)), ["-f", "mp3", "-"]);
      const takes = Object.keys(TAKES).filter((t) => fs.existsSync(takeFile(mode, n, t)));
      const play = (label, b) => `<button class="play" data-src="${sound(b)}">${label}</button>`;
      rows += `<section data-mode="${mode}" data-n="${n}"><p><b>${n}.</b> ${esc(LINES[mode][i][1])}</p><div>${play("Play", clip)}` +
        `<label><input type="checkbox" class="bad"> Sounds American</label></div>` +
        takes.map((t) => `<div>${play(`Play take ${t}`, fs.readFileSync(takeFile(mode, n, t)))}` +
          `<label><input type="radio" name="${mode}${n}" value="${t}"> Use take ${t}</label></div>`).join("") + `</section>`;
    });
  }
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, bodySource ? "listen-to-draft.html" : "listen-to-bruce.html");
  fs.writeFileSync(file, `<!doctype html><html lang="en-AU"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Listen to Bruce</title><style>
body{font:18px/1.5 system-ui,sans-serif;max-width:720px;margin:0 auto;padding:24px 16px 200px;color:#17302b;background:#f6f9f8}
section{background:#fff;border:1px solid #cfdcd8;border-radius:10px;padding:12px 16px;margin:10px 0}section.heard{border-left:6px solid #1d6b5a}
p{margin:0 0 8px}section div{display:flex;gap:18px;align-items:center;margin:6px 0}
button{font:inherit;min-height:44px;padding:0 18px;border:0;border-radius:8px;background:#1d6b5a;color:#fff;cursor:pointer}button.on{background:#8a3b12}
label{display:flex;gap:8px;align-items:center;min-height:44px;cursor:pointer}input{width:22px;height:22px}
footer{position:fixed;bottom:0;left:0;right:0;background:#fff;border-top:2px solid #1d6b5a;padding:12px 16px}footer>div{max-width:720px;margin:auto}
textarea{width:100%;box-sizing:border-box;font:inherit;height:4.2em}</style>
<h1>Listen to Bruce</h1><p>Play each line. Tick any line where a word sounds American. A green edge means you've heard it.
When you're done, copy the text at the bottom and paste it to Claude.</p>${rows}
<footer><div><span id="count" aria-live="polite"></span><textarea id="out" readonly aria-label="Text to paste to Claude"></textarea></div></footer>
<script>
const player=new Audio();let on;const all=[...document.querySelectorAll("section")];
const key="bruce-check${bodySource ? "-draft" : ""}";let saved={};try{saved=JSON.parse(localStorage.getItem(key))||{}}catch{}
const id=s=>s.dataset.mode+s.dataset.n;
function show(){const list=(m,f)=>all.filter(s=>s.dataset.mode===m).map(f).filter(Boolean).join(" ")||"none";
const bad=s=>s.querySelector(".bad").checked&&s.dataset.n;
const pick=s=>{const r=s.querySelector("input[type=radio]:checked");return r&&s.dataset.n+r.value};
const heard=all.filter(s=>s.classList.contains("heard")).length;
document.getElementById("count").textContent="Heard "+heard+" of "+all.length+" lines";
let t="Heard "+heard+" of "+all.length+". American lines: box "+list("box",bad)+"; body "+list("body",bad)+".";
if(document.querySelector("input[type=radio]"))t+=" Takes to use: box "+list("box",pick)+"; body "+list("body",pick)+".";
document.getElementById("out").value=t;
all.forEach(s=>saved[id(s)]={heard:s.classList.contains("heard"),bad:s.querySelector(".bad").checked});
try{localStorage.setItem(key,JSON.stringify(saved))}catch{}}
all.forEach(s=>{const v=saved[id(s)];if(v){s.classList.toggle("heard",v.heard);s.querySelector(".bad").checked=v.bad}});
function stop(){if(on){on.classList.remove("on");on=null}}
player.onended=()=>{on.closest("section").classList.add("heard");stop();show()};
document.addEventListener("click",e=>{const b=e.target.closest(".play");if(!b)return;const same=b===on;player.pause();stop();if(same)return;
on=b;b.classList.add("on");player.src=b.dataset.src;player.play()});
document.addEventListener("change",show);show();
</script></html>`);
  console.log(`Made ${file}`);
}

// The Voice Changer turns a recording into Bruce's voice. Unlike text to speech, it has an
// accent setting: 0 keeps the speaker's own accent, 1 changes it to target_accent.
async function changeVoice(voice, mp3, settings) {
  const form = new FormData();
  form.append("audio", new Blob([mp3], { type: "audio/mpeg" }), "in.mp3");
  form.append("model_id", "eleven_voice_changer_v2");
  form.append("voice_changer_mode", "speech");
  for (const [k, v] of Object.entries(settings)) form.append(k, String(v));
  const res = await api(`/v1/voice-changer/${voice.voice_id}?output_format=mp3_44100_128`, form);
  return Buffer.from(await res.arrayBuffer());
}

async function accent() {
  const voice = await findVoice(NAME);
  const marked = [2, 3, 5, 6, 9, 12, 14, 18]; // the lines Les heard American words in
  const pcm = decode(DRAFT);
  SOURCES.body = DRAFT;
  const at = spans("body", pcm);
  const parts = marked.flatMap((n) => [pcm.subarray(at[n - 1][0], at[n - 1][1]), new Float32Array(RATE)]);
  const joined = new Float32Array(parts.reduce((t, p) => t + p.length, 0));
  let i = 0;
  for (const p of parts) { joined.set(p, i); i += p.length; }
  const tests = [
    ["New Bruce, accent set to Australian", "accent-1.mp3", encode(joined, ["-f", "mp3", "-"]), { target_accent: "australian", accent_strength: 1 }],
  ];
  // For comparison, the same lines as they are now.
  let body = `<h2>Before</h2><audio controls src="data:audio/mpeg;base64,${tests[0][2].toString("base64")}"></audio>`;
  let made = 0;
  for (const [title, name, input, settings] of tests) {
    const file = path.join(OUT, "takes", name);
    try {
      if (!fs.existsSync(file)) fs.writeFileSync(file, await changeVoice(voice, input, settings));
      body += `<h2>${title}</h2><audio controls src="data:audio/mpeg;base64,${matched(file).toString("base64")}"></audio>`;
      made++;
      console.log(`Made ${title}`);
    } catch (e) {
      console.log(`${title} failed: ${e.message}`);
    }
  }
  if (!made) throw new Error("The test didn't work");
  const page = path.join(OUT, "accent-test.html");
  fs.writeFileSync(page, `<!doctype html><html lang="en-AU"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Accent test</title>
<style>body{font:18px/1.5 system-ui,sans-serif;max-width:640px;margin:auto;padding:24px 16px;color:#17302b}audio{width:100%}</style><h1>Accent test</h1>${body}</html>`);
  console.log(`Made ${page}`);
}

const [command, mode, ...rest] = process.argv.slice(2);
if (command === "check") {
  await describeVoices(NAME);
} else if (command === "page") page(mode === "draft" ? DRAFT : undefined);
else if (command === "sample") await sample();
else if (command === "full") await full(mode);
else if (command === "accent") await accent();
else if (command === "pick") await pick(mode, rest[0]);
else if (command === "retry") await retry(mode);
else if ((command === "redo" || command === "build") && LINES[mode]) await (command === "redo" ? redo : build)(mode, rest);
else throw new Error("Use check, page, sample, full, pick, retry, redo or build. See the top of this file");
