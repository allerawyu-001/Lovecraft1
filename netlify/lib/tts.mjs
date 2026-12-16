// Shared Gemini Text-to-Speech synthesizer used by both the Welcome Voice preview
// and the recipient's spoken welcome message.
import { GoogleGenAI } from "@google/genai";
import { VALID_VOICE_IDS } from "./experience.mjs";

export const WELCOME_TEXT = "Welcome, Habibti. Before we begin, I want you to know that this moment is not ordinary. There’s something special waiting for you. Are you ready?";

// Server-side in-memory cache keyed by voiceName + text
const ttsCache = new Map();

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

export async function synthesizeGeminiSpeech(apiKey, voiceName, text = WELCOME_TEXT) {
  if (!VALID_VOICE_IDS.includes(voiceName)) {
    throw new Error(`Unsupported voice "${voiceName}".`);
  }
  const cleanText = String(text || WELCOME_TEXT).trim();
  const cacheKey = `${voiceName}:${cleanText}`;
  if (ttsCache.has(cacheKey)) {
    return { ...ttsCache.get(cacheKey), cached: true };
  }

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
        input: [{ type: "text", text: cleanText }],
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
        const out = { audio: base64Data, mimeType: "audio/wav", model: "gemini-3.8-flash-lite-tts" };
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
      contents: [{ parts: [{ text: cleanText }] }],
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
      const out = { audio: base64Data, mimeType: "audio/wav", model: "gemini-2.5-flash-preview-tts" };
      ttsCache.set(cacheKey, out);
      return { ...out, cached: false };
    }
  } catch (err) {
    lastError = err;
  }

  throw lastError || new Error(`Voice "${voiceName}" could not be synthesized.`);
}
