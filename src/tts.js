// Narração com as vozes neurais do Microsoft Edge (gratuitas, sem chave).
import fs from "node:fs";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";

let voicesCache = null;

export async function listVoices() {
  if (voicesCache) return voicesCache;
  const tts = new MsEdgeTTS();
  try {
    const voices = await tts.getVoices();
    voicesCache = voices
      .map((v) => ({ id: v.ShortName, locale: v.Locale, gender: v.Gender, name: v.FriendlyName }))
      .sort((a, b) => a.locale.localeCompare(b.locale) || a.id.localeCompare(b.id));
    return voicesCache;
  } finally {
    tts.close();
  }
}

// Gera <dir>/audio.mp3 com a fala do texto. rate: "+10%", "-5%", etc.
export async function synthesize(text, { voice = "pt-BR-AntonioNeural", rate = "+0%", dir }) {
  fs.mkdirSync(dir, { recursive: true });
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    const tts = new MsEdgeTTS();
    try {
      await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const { audioFilePath } = await tts.toFile(dir, text, { rate });
      return audioFilePath;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    } finally {
      tts.close();
    }
  }
  throw new Error(`Falha na voz (${voice}): ${lastErr?.message || lastErr}`);
}
