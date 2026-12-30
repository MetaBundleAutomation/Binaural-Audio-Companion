// Shared by make-voices.mjs and fix-voice.mjs: talks to ElevenLabs and checks accents.
import fs from "node:fs";

// The accent each voice must have. A voice whose ElevenLabs label differs is refused.
export const REQUIRED_ACCENT = { Bruce: "australian" };
// The exact voice to use, by ElevenLabs ID, because two voices can share a name.
// Les chose this Bruce (calm and relaxing) on 30 December 2026, over 8HOgpuH7Mid4fwQK1Jln.
export const VOICE_IDS = { Bruce: "oWkrg9oYgops1oFQKi3y" };
export const MODEL = "eleven_multilingual_v2";
export const SPEEDS = { Emily: 0.8, Bruce: 0.9 }; // 1 is normal, lower is slower

export async function api(url, body) {
  const base = process.env.ELEVENLABS_BASE ?? "https://api.elevenlabs.io"; // changed only for tests
  const key = process.env.ELEVENLABS_API_KEY
    ?? fs.readFileSync(".env.local", "utf8").match(/^ELEVENLABS_API_KEY=(.+)$/m)?.[1].trim();
  if (!key) throw new Error("No ELEVENLABS_API_KEY line found in .env.local");
  const form = body instanceof FormData;
  const res = await fetch(base + url, {
    method: body ? "POST" : "GET",
    headers: { "xi-api-key": key, ...(form ? {} : { "content-type": "application/json" }) },
    body: form ? body : body && JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`ElevenLabs said ${res.status}: ${await res.text()}`);
  return res;
}

// Every voice with this name, or just the chosen one if there is a choice in VOICE_IDS.
export async function candidates(name) {
  const { voices } = await (await api("/v1/voices")).json();
  const id = VOICE_IDS[name];
  return voices.filter((v) => (id ? v.voice_id === id : v.name.startsWith(name)));
}

export async function findVoice(name) {
  const matches = await candidates(name);
  if (matches.length !== 1) {
    throw new Error(`Expected one voice called ${name} in My Voices, found ${matches.length}. ` +
      "Run: node scripts/fix-voice.mjs check. Then put the right ID in VOICE_IDS in scripts/voice-api.mjs");
  }
  checkAccent(name, matches[0]);
  return matches[0];
}

export function checkAccent(name, voice) {
  const accent = voice.labels?.accent ?? "none given";
  const wanted = REQUIRED_ACCENT[name];
  console.log(`${voice.name}: accent label "${accent}", type ${voice.category ?? "unknown"}`);
  if (wanted && accent.toLowerCase() !== wanted) {
    throw new Error(`${name} must be ${wanted}, but ElevenLabs labels this voice "${accent}". Nothing was made.`);
  }
}

export const BOX = [
  [0, "Let's do some box breathing together. Breathe in through your nose, out through your mouth. We'll begin in..."],
  [7.83, "Three."], [10.05, "Two."], [11.51, "One."],
  [12.58, "Inhale."], [16.58, "Hold."], [20.58, "Exhale."], [24.58, "Hold."],
];

// Body scan: reads "(pause N seconds)" then the words, from the script file.
export function bodyLines() {
  const text = fs.readFileSync("scripts/CRUX voice scripts.txt", "utf8");
  const section = text.split("BOX BREATHING")[0];
  return [...section.matchAll(/\(pause (\d+) seconds\)\r?\n(.+)/g)].map((m) => [Number(m[1]), m[2].trim()]);
}

// What the voice is sent for a body scan line: a gentle pause after each sentence, and
// respellings for words it says wrongly. The words on screen and in the script don't change.
export function spoken(text) {
  // Without a capital and a full stop, a line gets rushed into the next one.
  const sentence = text[0].toUpperCase() + text.slice(1).replace(/,$/, "") + (/[.!?]$/.test(text) ? "" : ".");
  return sentence
    .replace("Again breathe in", "Again, breathe in")
    .replace("Breathe in fully, ", 'Breathe in fully, <break time="0.5s" /> ')
    .replace("And breathe out, let it", 'And breathe out, <break time="0.5s" /> let it')
    .replace(/\btongue\b/g, "tung")
    .replace("On your next exhale, ", 'On your next exhale, <break time="0.5s" /> ')
    .replace(/([.!?]) (?=\S)/g, '$1 <break time="0.8s" /> ');
}

// Free: lists every voice with this name, and which of them made recent recordings.
export async function describeVoices(name) {
  const { voices } = await (await api("/v1/voices")).json();
  const matches = voices.filter((v) => v.name.startsWith(name));
  let history = null;
  try {
    history = (await (await api("/v1/history?page_size=1000")).json()).history;
  } catch (e) {
    console.log(`Couldn't read the ElevenLabs history: ${e.message}`);
  }
  for (const [i, v] of matches.entries()) {
    console.log(`\n${i + 1}. ${v.name}${i === 0 ? "  (first in the list, so the old script would pick this one)" : ""}`);
    console.log(`   ID: ${v.voice_id}   type: ${v.category ?? "unknown"}`);
    console.log(`   labels: ${JSON.stringify(v.labels ?? {})}`);
    if (v.description) console.log(`   description: ${v.description}`);
    for (const l of v.verified_languages ?? []) console.log(`   tested for: ${l.language}, ${l.accent ?? "no accent given"}, ${l.model_id}`);
    if (v.preview_url) console.log(`   hear it: ${v.preview_url}`);
    if (history) {
      const mine = history.filter((h) => h.voice_id === v.voice_id);
      const crux = mine.filter((h) => /let the belly drop completely|Hold\.|Relax\.|your awareness/.test(h.text ?? ""));
      console.log(`   recordings in history: ${mine.length}, of which CRUX lines: ${crux.length}`);
    }
  }
  if (!matches.length) console.log(`No voice called ${name} in My Voices`);
}
