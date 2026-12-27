// Makes the CRUX voice recordings with ElevenLabs.
//   node scripts/make-voices.mjs box    (box breathing, short test)
//   node scripts/make-voices.mjs body   (body scan, long)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const VOICES = ["Emily", "Bruce"];
const SPEEDS = { Emily: 0.8, Bruce: 0.9 }; // 1 is normal, lower is slower
const key = fs.readFileSync(".env.local", "utf8").match(/^ELEVENLABS_API_KEY=(.+)$/m)?.[1].trim();
if (!key) throw new Error("No ELEVENLABS_API_KEY line found in .env.local");

async function api(url, body) {
  const res = await fetch("https://api.elevenlabs.io" + url, {
    method: body ? "POST" : "GET",
    headers: { "xi-api-key": key, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`ElevenLabs said ${res.status}: ${await res.text()}`);
  return res;
}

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
async function speak(voiceId, text, speed) {
  const id = crypto.createHash("md5").update(voiceId + text + (speed === 0.9 ? "" : speed)).digest("hex");
  const file = path.join(os.tmpdir(), `crux-${id}.mp3`);
  if (!fs.existsSync(file)) {
    const res = await api(`/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`, {
      text,
      model_id: "eleven_multilingual_v2",
      voice_settings: { stability: 0.7, similarity_boost: 0.75, speed },
    });
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
  return frames(fs.readFileSync(file));
}

// Box breathing: each cue starts at the same second as the old recordings.
const BOX = [
  [0, "Let's do some box breathing together. Breathe in through your nose, out through your mouth. We'll begin in..."],
  [7.83, "Three."], [10.05, "Two."], [11.51, "One."],
  [12.58, "Inhale."], [16.58, "Hold."], [20.58, "Exhale."], [24.58, "Hold."],
];

// Body scan: reads "(pause N seconds)" then the words, from the script file.
function bodyLines() {
  const text = fs.readFileSync("scripts/CRUX voice scripts.txt", "utf8");
  const section = text.split("BOX BREATHING")[0];
  return [...section.matchAll(/\(pause (\d+) seconds\)\r?\n(.+)/g)].map((m) => [Number(m[1]), m[2].trim()]);
}

const mode = process.argv[2];
if (mode !== "box" && mode !== "body") throw new Error("Add box or body to the end of the command");

const all = (await (await api("/v1/voices")).json()).voices;
for (const name of VOICES) {
  const voice = all.find((v) => v.name.startsWith(name));
  if (!voice) throw new Error(`Couldn't find ${name} in My Voices`);
  const out = [];
  const now = () => out.length * FRAME_S;
  const quietUntil = (s) => { while (now() + FRAME_S / 2 < s) out.push(silent); };

  if (mode === "box") {
    for (const [start, text] of BOX) {
      if (now() > start + 0.1) console.log(`Warning: ${name} is running late before "${text}"`);
      quietUntil(start);
      out.push(...(await speak(voice.voice_id, text, SPEEDS[name])));
    }
    quietUntil(28.63);
  } else {
    for (const [pause, text] of bodyLines()) {
      quietUntil(now() + pause);
      out.push(...(await speak(voice.voice_id, text, SPEEDS[name])));
      process.stdout.write(".");
    }
  }

  const file = mode === "box"
    ? `public/audio/box-breathing-${name.toLowerCase()}.mp3`
    : `public/audio/${name.toLowerCase()}_body_scan_v2.mp3`;
  fs.writeFileSync(file, Buffer.concat(out));
  console.log(`\nMade ${file} (${Math.round(now())} seconds)`);
}