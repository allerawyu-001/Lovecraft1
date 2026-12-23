// Creator-only transcription & timestamped subtitle alignment for the personal voice message.
// Primary engine: Gemini 3.5 Transcribe via @google/genai v1beta Interactions API (store: false).
// Fallback: Gemini 2.5 Flash generateContent JSON timestamped segments when needed.
import { GoogleGenAI } from "@google/genai";
import { HttpError, handler, env, db, limitByIp, requireCreatorAccess, logEvent } from "../lib/security.mjs";
import {
  experienceRef,
  isCloudinaryAsset,
  signedAssetUrl,
  normalizeVoiceMessage
} from "../lib/media.mjs";
import { analyzeWavTiming } from "../lib/tts.mjs";

const MAX_TRANSCRIBE_BYTES = 12 * 1024 * 1024;
const MAX_SEGMENTS = 300;
const MAX_SEGMENT_TEXT = 400;

function normalizeSegments(rawSegments = [], durationHint = 0) {
  if (!Array.isArray(rawSegments)) return [];
  const cap = durationHint > 0 ? durationHint + 2 : 3600;
  const cleaned = [];
  for (const item of rawSegments) {
    if (!item || typeof item !== "object") continue;
    const text = String(item.text || "").replace(/\s+/g, " ").trim().slice(0, MAX_SEGMENT_TEXT);
    if (!text) continue;
    const start = Number(item.start);
    const end = Number(item.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const s = Math.max(0, Math.min(cap, Math.round(start * 100) / 100));
    const e = Math.max(s + 0.1, Math.min(cap, Math.round(end * 100) / 100));
    cleaned.push({ start: s, end: e, text });
    if (cleaned.length >= MAX_SEGMENTS) break;
  }
  cleaned.sort((a, b) => a.start - b.start || a.end - b.end);
  return cleaned;
}

function parseJsonFromModel(rawText) {
  const txt = String(rawText || "").trim();
  if (!txt) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(txt);
  const candidate = (fenced ? fenced[1] : txt).trim();
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch {}
    }
    return null;
  }
}

function splitFallbackTextToSegments(text, duration) {
  const cleaned = String(text || "").replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  const phrases = (cleaned.match(/[^.!?\n]+[.!?]*/g) || [cleaned])
    .map((p) => p.trim())
    .filter(Boolean);
  if (!phrases.length) return [];
  const safeDur = duration > 0 ? duration : Math.max(4, phrases.length * 3);
  const weights = phrases.map((p) => Math.max(1, p.length));
  const total = weights.reduce((a, b) => a + b, 0);
  let cursor = 0;
  return phrases.map((p, i) => {
    const span = (weights[i] / total) * safeDur;
    const start = Math.round(cursor * 100) / 100;
    cursor += span;
    const end = Math.round(Math.max(start + 0.2, Math.min(safeDur, cursor)) * 100) / 100;
    return { start, end, text: p.slice(0, MAX_SEGMENT_TEXT) };
  });
}

function parseTimeToSeconds(val) {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  const str = String(val || "").trim();
  if (!str) return NaN;
  if (/^\d+(?:\.\d+)?$/.test(str)) return Number(str);
  const parts = str.split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return NaN;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return NaN;
}

async function transcribeWithGemini(apiKey, audioBuffer, mimeType, durationHint) {
  const base64Audio = audioBuffer.toString("base64");
  const cleanMime = String(mimeType || "audio/mpeg").split(";")[0].trim() || "audio/mpeg";
  let lastError = null;

  // 1. Primary path: gemini-3.5-transcribe via v1beta Interactions API
  try {
    const audioAi = new GoogleGenAI({
      apiKey,
      apiVersion: "v1beta",
      httpOptions: { headers: { "User-Agent": "aistudio-build" } }
    });
    if (audioAi.interactions?.create) {
      const interaction = await audioAi.interactions.create({
        model: "gemini-3.5-transcribe",
        input: [
          {
            type: "audio",
            data: base64Audio,
            mime_type: cleanMime
          }
        ],
        response_format: {
          type: "object",
          properties: {
            text: { type: "string" },
            segments: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  start: { type: "number" },
                  end: { type: "number" },
                  text: { type: "string" }
                }
              }
            }
          }
        },
        generation_config: {
          audio_config: { timestamp_granularity: "segment" }
        },
        store: false
      });

      const rawOutput = interaction?.output_text
        || interaction?.outputs?.[0]?.text
        || (typeof interaction?.output === "string" ? interaction.output : "");
      const parsed = typeof interaction?.output === "object" && !Array.isArray(interaction.output)
        ? interaction.output
        : parseJsonFromModel(rawOutput);

      if (parsed && Array.isArray(parsed.segments) && parsed.segments.length > 0) {
        const mapped = parsed.segments.map((s) => ({
          start: parseTimeToSeconds(s.start ?? s.start_time ?? s.startTime),
          end: parseTimeToSeconds(s.end ?? s.end_time ?? s.endTime),
          text: s.text || s.transcript || ""
        }));
        const segments = normalizeSegments(mapped, durationHint);
        if (segments.length > 0) {
          return {
            text: String(parsed.text || segments.map((s) => s.text).join(" ")).trim(),
            segments,
            alignmentMethod: "gemini-timestamped",
            model: "gemini-3.5-transcribe"
          };
        }
      }

      const plainText = String(parsed?.text || rawOutput || "").trim();
      if (plainText) {
        if (cleanMime.includes("wav")) {
          const wavTiming = analyzeWavTiming(audioBuffer, plainText);
          if (wavTiming?.segments?.length) {
            return {
              text: plainText,
              segments: normalizeSegments(wavTiming.segments, wavTiming.duration || durationHint),
              alignmentMethod: wavTiming.method || "acoustic-phrase-alignment",
              model: "gemini-3.5-transcribe"
            };
          }
        }
        return {
          text: plainText,
          segments: splitFallbackTextToSegments(plainText, durationHint),
          alignmentMethod: "weighted-duration",
          model: "gemini-3.5-transcribe"
        };
      }
    }
  } catch (err) {
    lastError = err;
  }

  // 2. Fallback path: gemini-2.5-flash via v1beta generateContent returning JSON segments
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const prompt = [
      "Transcribe this personal voice message accurately in its original language (which may be English, Hausa, or a mix).",
      `Total approximate duration: ${durationHint > 0 ? `${Math.round(durationHint * 10) / 10} seconds` : "unknown"}.`,
      "Return ONLY valid JSON with this exact shape:",
      '{"text":"full transcript","segments":[{"start":0.0,"end":3.2,"text":"exact spoken phrase"}]}',
      "Keep segments natural, sentence- or clause-length (roughly 2 to 6 seconds each), strictly chronological, with start and end in decimal seconds."
    ].join("\n");

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              { inlineData: { mimeType: cleanMime, data: base64Audio } }
            ]
          }
        ],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.1
        }
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error?.message || `HTTP ${res.status}`);
    }
    const rawText = data.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
    const parsed = parseJsonFromModel(rawText);
    if (parsed && Array.isArray(parsed.segments) && parsed.segments.length > 0) {
      const mapped = parsed.segments.map((s) => ({
        start: parseTimeToSeconds(s.start ?? s.start_time ?? s.startTime),
        end: parseTimeToSeconds(s.end ?? s.end_time ?? s.endTime),
        text: s.text || ""
      }));
      const segments = normalizeSegments(mapped, durationHint);
      if (segments.length > 0) {
        return {
          text: String(parsed.text || segments.map((s) => s.text).join(" ")).trim(),
          segments,
          alignmentMethod: "gemini-timestamped",
          model: "gemini-2.5-flash"
        };
      }
    }
    const plain = String(parsed?.text || rawText || "").trim();
    if (plain) {
      if (cleanMime.includes("wav")) {
        const wavTiming = analyzeWavTiming(audioBuffer, plain);
        if (wavTiming?.segments?.length) {
          return {
            text: plain,
            segments: normalizeSegments(wavTiming.segments, wavTiming.duration || durationHint),
            alignmentMethod: wavTiming.method || "acoustic-phrase-alignment",
            model: "gemini-2.5-flash"
          };
        }
      }
      return {
        text: plain,
        segments: splitFallbackTextToSegments(plain, durationHint),
        alignmentMethod: "weighted-duration",
        model: "gemini-2.5-flash"
      };
    }
  } catch (err) {
    lastError = err;
  }

  throw lastError || new Error("Could not generate a transcript for this recording.");
}

export default handler(async (body, request, context) => {
  await limitByIp(context, "transcript", 40);
  const access = await requireCreatorAccess(request);
  const { action, experienceId: id } = body;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new HttpError(404, "Not found.");

  const ref = experienceRef(id);
  const snap = await ref.get();
  const experience = snap.data();
  if (!access.owns(experience?.ownerUid)) throw new HttpError(404, "Not found.");

  const voice = normalizeVoiceMessage(experience.media || {});
  if (!voice || !isCloudinaryAsset(voice)) {
    throw new HttpError(400, "Upload your personal voice message before generating or saving subtitles.");
  }

  if (action === "transcribe") {
    const apiKey = env("GEMINI_API_KEY");
    const signedUrl = signedAssetUrl(voice, 300);
    if (!signedUrl) throw new HttpError(400, "Voice message audio is unavailable.");

    let res;
    try {
      res = await fetch(signedUrl);
    } catch {
      throw new HttpError(502, "Could not fetch your uploaded voice message for transcription.");
    }
    if (!res.ok) {
      throw new HttpError(502, `Could not read the uploaded recording (${res.status}).`);
    }
    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength > MAX_TRANSCRIBE_BYTES) {
      throw new HttpError(400, "This recording is too large for automatic transcription (max 12 MB). You can enter subtitle lines manually below.");
    }
    const audioBuffer = Buffer.from(arrayBuf);
    const durationHint = typeof voice.duration === "number" && voice.duration > 0 ? voice.duration : 0;

    let result;
    try {
      result = await transcribeWithGemini(apiKey, audioBuffer, voice.mimeType || voice.contentType || "audio/mpeg", durationHint);
    } catch (err) {
      logEvent("transcript_failed", { experienceId: id, reason: String(err?.message || "unknown").slice(0, 120) });
      throw new HttpError(502, "Automatic transcription couldn’t complete right now. Please try again or enter subtitle lines manually.");
    }

    const transcript = {
      text: result.text.slice(0, 12000),
      segments: result.segments,
      alignmentMethod: result.alignmentMethod,
      model: result.model,
      reviewed: false,
      updatedAt: Date.now()
    };

    await db().runTransaction(async (tx) => {
      const fresh = (await tx.get(ref)).data() || {};
      const media = fresh.media || {};
      const currentVoice = normalizeVoiceMessage(media);
      if (!currentVoice || currentVoice.publicId !== voice.publicId) {
        throw new HttpError(409, "Your voice message changed while transcribing. Reload and try again.");
      }
      const nextAudio = { ...currentVoice, transcript };
      const nextAudioFiles = Array.isArray(media.audioFiles)
        ? media.audioFiles.map((a, idx) => (idx === 0 && a.publicId === currentVoice.publicId ? nextAudio : a))
        : [nextAudio];
      tx.update(ref, {
        media: {
          ...media,
          audio: nextAudio,
          audioFiles: nextAudioFiles
        }
      });
    });

    logEvent("transcript_generated", { experienceId: id, method: transcript.alignmentMethod, count: transcript.segments.length });
    return { ok: true, transcript };
  }

  if (action === "save") {
    const durationHint = typeof voice.duration === "number" && voice.duration > 0 ? voice.duration : 0;
    const segments = normalizeSegments(body.segments, durationHint);
    const fullText = segments.map((s) => s.text).join(" ").trim().slice(0, 12000);
    const transcript = segments.length > 0
      ? {
          text: fullText,
          segments,
          alignmentMethod: "creator-reviewed",
          reviewed: true,
          updatedAt: Date.now()
        }
      : null;

    await db().runTransaction(async (tx) => {
      const fresh = (await tx.get(ref)).data() || {};
      const media = fresh.media || {};
      const currentVoice = normalizeVoiceMessage(media);
      if (!currentVoice) throw new HttpError(400, "No personal voice message found.");
      const nextAudio = { ...currentVoice };
      if (transcript) nextAudio.transcript = transcript;
      else delete nextAudio.transcript;
      const nextAudioFiles = Array.isArray(media.audioFiles)
        ? media.audioFiles.map((a, idx) => (idx === 0 && a.publicId === currentVoice.publicId ? nextAudio : a))
        : [nextAudio];
      tx.update(ref, {
        media: {
          ...media,
          audio: nextAudio,
          audioFiles: nextAudioFiles
        }
      });
    });

    logEvent("transcript_saved", { experienceId: id, count: segments.length });
    return { ok: true, transcript };
  }

  throw new HttpError(400, "Unknown action.");
});
