// Makes the CRUX voice recordings with ElevenLabs.
//   node scripts/make-voices.mjs box    (box breathing, short test)
//   node scripts/make-voices.mjs body   (body scan, long)
//
// Recordings go in voice-check/, never straight into the app. Before one is used:
// listen to every line (scripts/fix-voice.mjs makes the page) and match the loudness.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { api, findVoice, BOX, bodyLines, spoken, MODEL, SPEEDS } from "./voice-api.mjs";

const VOICES = ["Emily", "Bruce"];
const OUT = "voice-check";
fs.mkdirSync(path.join(OUT, "saved"), { recursive: true });

// Keep only the sound frames of an mp3 (drops labels that would upset joining).
function frames(buf) {
  const rates = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const out = [];
  let i = buf.toString("latin1", 0, 3) === "ID3"
    ? 10 + ((buf[6] << 21) | (buf[7] << 14) | (buf[8] << 7) | buf[9]) : 0;
  while (i + 4 <= buf.length) {
    const kbps = rates[buf[i + 2] >> 4];
    if (buf[i] !== 0xff || (buf[i + 1] & 0xfe) !== 0xfa || !kbps) { i++; continue; }
    const len = Math.floor((144000 * kbps) / 44100) + ((buf[i + 2] >> 1) & 1);
    const frame = buf.subarray(i, i + len);
    if (!frame.includes("Xing") && !frame.includes("Info")) out.push(frame);
    i += len;
  }
  return out;
}

const FRAME_S = 1152 / 44100;
const silent = Buffer.alloc(417);
silent.set([0xff, 0xfb, 0x90, 0xc4]);

// Each line is saved after it's made, so running again doesn't use more credits.
// The lines before and after are sent too, so a short line isn't read with no context.
async function speak(voiceId, lines, i, speed) {
  const text = lines[i][1];
  const plain = (t) => t?.replace(/<break[^>]*> /g, "");
  const previous_text = plain(lines[i - 1]?.[1]);
  const next_text = plain(lines[i + 1]?.[1]);
  const id = crypto.createHash("md5").update(JSON.stringify([voiceId, text, previous_text, next_text, speed, MODEL])).digest("hex");
  const file = path.join(OUT, "saved", `${id}.mp3`);
  if (!fs.existsSync(file)) {
    const res = await api(`/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`, {
      text,
      previous_text,
      next_text,
      model_id: MODEL,
      voice_settings: { stability: 0.7, similarity_boost: 0.75, speed },
    });
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
  return frames(fs.readFileSync(file));
}

const mode = process.argv[2];
if (mode !== "box" && mode !== "body") throw new Error("Add box or body to the end of the command");

for (const name of VOICES) {
  const voice = await findVoice(name);
  const out = [];
  const now = () => out.length * FRAME_S;
  const quietUntil = (s) => { while (now() + FRAME_S / 2 < s) out.push(silent); };

  if (mode === "box") {
    for (const [i, [start, text]] of BOX.entries()) {
      if (now() > start + 0.1) console.log(`Warning: ${name} is running late before "${text}"`);
      quietUntil(start);
      out.push(...(await speak(voice.voice_id, BOX, i, SPEEDS[name])));
    }
    quietUntil(28.63);
  } else {
    const lines = bodyLines().map(([pause, text]) => [pause, spoken(text)]);
    for (const [i, [pause]] of lines.entries()) {
      quietUntil(now() + pause);
      out.push(...(await speak(voice.voice_id, lines, i, SPEEDS[name])));
      process.stdout.write(".");
    }
  }

  const file = mode === "box"
    ? `${OUT}/box-breathing-${name.toLowerCase()}.mp3`
    : `${OUT}/${name.toLowerCase()}_body_scan_v2.mp3`;
  fs.writeFileSync(file, Buffer.concat(out));
  console.log(`\nMade ${file} (${Math.round(now())} seconds)`);
}