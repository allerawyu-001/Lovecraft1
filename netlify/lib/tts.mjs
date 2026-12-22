// Shared Gemini Text-to-Speech synthesizer used by both the Welcome Voice preview
// and the recipient's spoken welcome message & announcement.
import { GoogleGenAI } from "@google/genai";
import { VALID_VOICE_IDS } from "./experience.mjs";

export const WELCOME_TEXT = [
  "Welcome, Hauwa'u. ❤️",
  "It's a pleasure to have you here.",
  "I hope life has been kind to you and that you're having a beautiful day.",
  "For a moment, let the world slow down. Set aside whatever may be occupying your mind, and allow yourself to be fully present.",
  "What awaits you is more than just a collection of words, sounds, and memories. It's a little journey, thoughtfully put together with you in mind.",
  "Every moment has been prepared with care, and there's a beautiful story waiting to unfold.",
  "So, get comfortable, keep your heart open, and enjoy the journey.",
  "And remember, the best moments are sometimes the ones we never see coming.",
  "Shall we begin?"
].join("\n");
export const ANNOUNCEMENT_TEXT = "Hauwa'u, yanzu za mu fara idan har kina shirye. Yanzu za ki ga kamar wani kira ya shigo. Sai ki ɗaga wayar, sannan ki ci gaba da tattaunawa da wanda aka turo miki.";

// Strip decorative heart emoji when sending text to TTS so voices do not read emoji names aloud.
const spokenTextFor = (text) => String(text || "").replace(/\u2764\uFE0F?/g, "").replace(/[ \t]+/g, " ").trim();

// Server-side in-memory cache and in-flight deduplication keyed by voiceName + text
const ttsCache = new Map();
const inFlightTts = new Map();

export function pcmToWav(pcmBuffer, sampleRate = 24000, channels = 1) {
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34); // 16-bit
  header.write("data", 36);
  header.writeUInt32LE(pcmBuffer.length, 40);
  return Buffer.concat([header, pcmBuffer]);
}

// Split spoken text into natural clause/sentence phrases for audio-pause alignment.
export function splitSpeechPhrases(text) {
  const cleaned = String(text || "").trim().replace(/\s+/g, " ");
  if (!cleaned) return [];
  const matches = cleaned.match(/[^.!?,;:]+[.!?,;:]*/g);
  return (matches || [cleaned]).map((part) => part.trim()).filter(Boolean);
}

// Parse standard PCM16 WAV metadata & sample slice without external dependencies.
function parsePcm16Wav(buffer) {
  if (!buffer || buffer.length < 44) return null;
  if (buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") return null;

  let offset = 12;
  let sampleRate = 24000;
  let channels = 1;
  let bitsPerSample = 16;
  let audioFormat = 1;
  let dataStart = -1;
  let dataLength = 0;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const payloadStart = offset + 8;

    if (chunkId === "fmt " && payloadStart + 16 <= buffer.length) {
      audioFormat = buffer.readUInt16LE(payloadStart);
      channels = buffer.readUInt16LE(payloadStart + 2);
      sampleRate = buffer.readUInt32LE(payloadStart + 4);
      bitsPerSample = buffer.readUInt16LE(payloadStart + 14);
    } else if (chunkId === "data") {
      dataStart = payloadStart;
      dataLength = Math.min(chunkSize, Math.max(0, buffer.length - payloadStart));
      break;
    }

    offset = payloadStart + chunkSize + (chunkSize % 2);
  }

  if (audioFormat !== 1 || bitsPerSample !== 16 || dataStart < 0 || dataLength <= 0 || !sampleRate || !channels) {
    return null;
  }

  const frameBytes = channels * 2;
  const totalFrames = Math.floor(dataLength / frameBytes);
  return { sampleRate, channels, dataStart, totalFrames, frameBytes, duration: totalFrames / sampleRate };
}

function phraseWeight(phrase) {
  const letters = phrase.replace(/[^A-Za-z0-9ƁƊƘƳɓɗƙƴ'’]/g, "").length;
  const pauseBonus = /[.!?]$/.test(phrase) ? 4 : /[,;:]$/.test(phrase) ? 2 : 0;
  return Math.max(1, letters + pauseBonus);
}

// Compute phrase-level timing directly from the real WAV audio waveform (RMS energy + silence valleys).
// Zero external API calls; returns null only if buffer is not PCM16 WAV.
export function analyzeWavTiming(base64OrBuffer, text) {
  const buffer = Buffer.isBuffer(base64OrBuffer)
    ? base64OrBuffer
    : Buffer.from(String(base64OrBuffer || ""), "base64");
  const wav = parsePcm16Wav(buffer);
  const phrases = splitSpeechPhrases(text);
  if (!wav || !phrases.length || wav.duration <= 0) return null;

  const { sampleRate, channels, dataStart, totalFrames, frameBytes, duration } = wav;
  const windowSec = 0.02; // 20ms analysis frames
  const framesPerWindow = Math.max(1, Math.round(sampleRate * windowSec));
  const numWindows = Math.ceil(totalFrames / framesPerWindow);
  const rms = new Float32Array(numWindows);
  let peakRms = 0;

  for (let w = 0; w < numWindows; w++) {
    const startFrame = w * framesPerWindow;
    const endFrame = Math.min(totalFrames, startFrame + framesPerWindow);
    let sumSq = 0;
    let count = 0;
    for (let f = startFrame; f < endFrame; f++) {
      const bytePos = dataStart + f * frameBytes;
      // Use channel 0 for mono/stereo speech envelope
      const sample = buffer.readInt16LE(bytePos) / 32768;
      sumSq += sample * sample;
      count++;
      if (channels > 1) {
        // Keep stride aligned cleanly without extra allocations
      }
    }
    const val = count ? Math.sqrt(sumSq / count) : 0;
    rms[w] = val;
    if (val > peakRms) peakRms = val;
  }

  // Fallback proportional timing if audio is completely silent
  const weights = phrases.map(phraseWeight);
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  if (peakRms < 0.005) {
    let cursor = 0;
    return {
      duration: Number(duration.toFixed(3)),
      speechStart: 0,
      speechEnd: Number(duration.toFixed(3)),
      method: "weighted-duration",
      segments: phrases.map((p, idx) => {
        const len = (weights[idx] / totalWeight) * duration;
        const seg = { text: p, start: Number(cursor.toFixed(3)), end: Number((cursor + len).toFixed(3)) };
        cursor += len;
        return seg;
      })
    };
  }

  const threshold = Math.max(0.008, peakRms * 0.08);
  let firstActive = 0;
  while (firstActive < numWindows - 1 && rms[firstActive] < threshold) firstActive++;
  let lastActive = numWindows - 1;
  while (lastActive > firstActive && rms[lastActive] < threshold) lastActive--;

  const speechStart = Math.max(0, firstActive * windowSec - 0.04);
  const speechEnd = Math.min(duration, (lastActive + 1) * windowSec + 0.05);
  const activeSpan = Math.max(0.2, speechEnd - speechStart);

  // Locate internal silence pauses (runs >= 80ms below silenceThreshold)
  const silenceThreshold = Math.max(0.006, peakRms * 0.11);
  const minPauseWindows = 4; // 80ms
  const pauses = [];
  let runStart = -1;
  for (let w = firstActive + 1; w < lastActive; w++) {
    if (rms[w] < silenceThreshold) {
      if (runStart < 0) runStart = w;
    } else if (runStart >= 0) {
      const len = w - runStart;
      if (len >= minPauseWindows) {
        pauses.push({
          start: runStart * windowSec,
          end: w * windowSec,
          center: ((runStart + w) / 2) * windowSec,
          length: len * windowSec
        });
      }
      runStart = -1;
    }
  }

  // Match internal phrase boundaries to nearest real acoustic pause around proportional expectation
  const boundaries = [speechStart];
  let cumWeight = 0;
  let lastBound = speechStart;
  const usedPauseIndices = new Set();

  for (let i = 0; i < phrases.length - 1; i++) {
    cumWeight += weights[i];
    const expected = speechStart + (cumWeight / totalWeight) * activeSpan;
    const minAllowed = lastBound + 0.25;
    const maxAllowed = speechEnd - 0.25 * (phrases.length - 1 - i);
    const searchRadius = Math.max(0.45, activeSpan * 0.16);

    let bestIdx = -1;
    let bestScore = Infinity;
    for (let pIdx = 0; pIdx < pauses.length; pIdx++) {
      if (usedPauseIndices.has(pIdx)) continue;
      const pause = pauses[pIdx];
      if (pause.center < minAllowed || pause.center > maxAllowed) continue;
      const dist = Math.abs(pause.center - expected);
      if (dist > searchRadius) continue;
      // Prefer longer, clearer pauses closer to expected cadence
      const score = dist - Math.min(0.25, pause.length * 0.5);
      if (score < bestScore) {
        bestScore = score;
        bestIdx = pIdx;
      }
    }

    let chosen = expected;
    if (bestIdx >= 0) {
      usedPauseIndices.add(bestIdx);
      chosen = pauses[bestIdx].end; // reveal next phrase right as speaker resumes after pause
    } else {
      chosen = Math.min(maxAllowed, Math.max(minAllowed, expected));
    }
    boundaries.push(chosen);
    lastBound = chosen;
  }
  boundaries.push(speechEnd);

  const segments = phrases.map((p, idx) => ({
    text: p,
    start: Number(boundaries[idx].toFixed(3)),
    end: Number(Math.max(boundaries[idx] + 0.15, boundaries[idx + 1]).toFixed(3))
  }));

  return {
    duration: Number(duration.toFixed(3)),
    speechStart: Number(speechStart.toFixed(3)),
    speechEnd: Number(speechEnd.toFixed(3)),
    method: pauses.length ? "acoustic-phrase-alignment" : "speech-bounded-weighted",
    segments
  };
}

function decorateResult(baseResult, cleanText) {
  const timing = analyzeWavTiming(baseResult.audio, cleanText);
  return {
    ...baseResult,
    duration: timing?.duration ?? null,
    timing
  };
}

export async function synthesizeGeminiSpeech(apiKey, voiceName, text = WELCOME_TEXT) {
  if (!VALID_VOICE_IDS.includes(voiceName)) {
    throw new Error(`Unsupported voice "${voiceName}".`);
  }
  const cleanText = String(text || WELCOME_TEXT).trim();
  const ttsText = spokenTextFor(cleanText);
  const cacheKey = `${voiceName}:${cleanText}`;
  if (ttsCache.has(cacheKey)) {
    return { ...ttsCache.get(cacheKey), cached: true };
  }
  if (inFlightTts.has(cacheKey)) {
    const shared = await inFlightTts.get(cacheKey);
    return { ...shared, cached: true };
  }

  const work = (async () => {
    let lastError = null;

    // Primary TTS engine: gemini-3.8-flash-lite-tts via @google/genai v1beta Interactions API
    try {
      const audioAi = new GoogleGenAI({
        apiKey,
        apiVersion: "v1beta",
        httpOptions: { headers: { "User-Agent": "aistudio-build" } }
      });

      if (audioAi.interactions?.create) {
        const interaction = await audioAi.interactions.create({
          model: "gemini-3.8-flash-lite-tts",
          input: [
            {
              type: "text",
              text: ttsText,
              annotations: [
                {
                  type: "speech_metadata",
                  style: "Warm, gentle, calm, heartfelt, natural conversational pacing"
                }
              ]
            }
          ],
          response_format: { type: "audio" },
          generation_config: {
            speech_config: [{ language: "en-US", voice: voiceName }]
          },
          store: false
        });

        if (interaction.output_audio?.data) {
          const mime = interaction.output_audio.mime_type || "audio/wav";
          let base64Data = interaction.output_audio.data;
          if (mime.includes("pcm") || mime.includes("l16")) {
            const rawBuffer = Buffer.from(base64Data, "base64");
            const rateMatch = mime.match(/rate=(\d+)/);
            base64Data = pcmToWav(rawBuffer, rateMatch ? Number(rateMatch[1]) : 24000).toString("base64");
          }
          const out = decorateResult(
            { audio: base64Data, mimeType: "audio/wav", model: "gemini-3.8-flash-lite-tts" },
            cleanText
          );
          ttsCache.set(cacheKey, out);
          return { ...out, cached: false };
        }
      }
    } catch (err) {
      lastError = err;
    }

    // Secondary TTS engine: gemini-2.5-flash-preview-tts via v1beta generateContent
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${encodeURIComponent(apiKey)}`;
      const payload = {
        contents: [{ parts: [{ text: ttsText }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName }
            }
          }
        }
      };

      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data.error?.message || `HTTP ${res.status}`;
        throw new Error(`Model gemini-2.5-flash-preview-tts: ${msg}`);
      }

      const parts = data.candidates?.[0]?.content?.parts || [];
      const audioPart = parts.find((p) => p.inlineData?.data);
      if (audioPart?.inlineData?.data) {
        const rawMime = audioPart.inlineData.mimeType || "audio/wav";
        let base64Data = audioPart.inlineData.data;
        if (rawMime.includes("pcm") || rawMime.includes("l16")) {
          const rawBuffer = Buffer.from(base64Data, "base64");
          const rateMatch = rawMime.match(/rate=(\d+)/);
          base64Data = pcmToWav(rawBuffer, rateMatch ? Number(rateMatch[1]) : 24000).toString("base64");
        }
        const out = decorateResult(
          { audio: base64Data, mimeType: "audio/wav", model: "gemini-2.5-flash-preview-tts" },
          cleanText
        );
        ttsCache.set(cacheKey, out);
        return { ...out, cached: false };
      }
    } catch (err) {
      lastError = err;
    }

    throw lastError || new Error(`Voice "${voiceName}" could not be synthesized.`);
  })();

  inFlightTts.set(cacheKey, work);
  try {
    return await work;
  } finally {
    inFlightTts.delete(cacheKey);
  }
}
