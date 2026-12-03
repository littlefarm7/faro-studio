// Linha de produção: roteiro → voz → visuais → edição → thumbnail → SEO → (upload).
// Os vídeos entram numa fila e são produzidos um de cada vez. Cada etapa reaproveita
// o que já existe no disco, então "Tentar de novo" continua de onde parou.
import fs from "node:fs";
import path from "node:path";
import { videos, molds, OUTPUT_DIR } from "./store.js";
import { writeScript } from "./ai.js";
import { synthesize } from "./tts.js";
import { getStyle } from "./styles.js";
import { prepareFonts, fetchVisuals, renderScene, concatScenes, makeThumbnail, duration } from "./media.js";
import { upload } from "./youtube.js";

export const STEPS = ["Roteiro", "Voz", "Visuais", "Edição", "Thumbnail", "SEO", "Upload"];
let busy = false;

export function jobDir(id) {
  return path.join(OUTPUT_DIR, id);
}

function update(id, patch) {
  return videos.upsert({ id, ...patch, updatedAt: Date.now() });
}

function log(id, msg) {
  const v = videos.get(id);
  update(id, { log: [...(v.log || []), `${new Date().toLocaleTimeString("pt-BR")} ${msg}`].slice(-80) });
}

export function enqueue({ moldId, topic, reference }) {
  const v = videos.upsert({
    moldId,
    topic,
    reference: reference || null,
    status: "queued",
    step: 0,
    progress: 0,
    log: [],
    createdAt: Date.now(),
  });
  tick();
  return v;
}

export function retry(id) {
  update(id, { status: "queued", error: null });
  tick();
}

export function resumeOnBoot() {
  for (const v of videos.all()) if (v.status === "running") update(v.id, { status: "queued" });
  tick();
}

async function tick() {
  if (busy) return;
  const next = videos.all().filter((v) => v.status === "queued").sort((a, b) => a.createdAt - b.createdAt)[0];
  if (!next) return;
  busy = true;
  try {
    await produce(next.id);
  } catch (err) {
    console.error(err);
    update(next.id, { status: "error", error: err.message });
    log(next.id, "Erro: " + err.message);
  } finally {
    busy = false;
    setImmediate(tick);
  }
}

async function produce(id) {
  let v = update(id, { status: "running", error: null });
  const mold = molds.get(v.moldId);
  if (!mold) throw new Error("Molde não encontrado.");
  const style = getStyle(mold.styleId);
  const format = mold.format || "16:9";
  const dir = jobDir(id);
  fs.mkdirSync(dir, { recursive: true });
  prepareFonts(dir);
  const step = (n, progress) => update(id, { step: n, progress });

  // 1. Roteiro
  step(0, 5);
  if (!v.script) {
    log(id, "Escrevendo roteiro…");
    const script = await writeScript({ mold, topic: v.topic, reference: v.reference });
    v = update(id, { script, title: script.title });
    log(id, `Roteiro pronto: ${script.scenes.length} cenas.`);
  }
  const scenes = v.script.scenes;

  // 2. Voz
  step(1, 15);
  for (let i = 0; i < scenes.length; i++) {
    const sceneDir = path.join(dir, `scene_${i}`);
    if (fs.existsSync(path.join(sceneDir, "audio.mp3"))) continue;
    await synthesize(scenes[i].narration, { voice: mold.voice, rate: mold.voiceRate || "+0%", dir: sceneDir });
    update(id, { progress: 15 + Math.round((15 * (i + 1)) / scenes.length) });
  }
  log(id, "Narração gerada.");

  // 3. Visuais
  step(2, 30);
  const used = new Set();
  const plan = v.visuals || [];
  for (let i = 0; i < scenes.length; i++) {
    if (plan[i]) {
      plan[i].forEach((x) => x.file && used.add(x.file));
      continue;
    }
    const audio = path.join(`scene_${i}`, "audio.mp3");
    const secs = await duration(audio, dir);
    const count = Math.max(1, Math.ceil(secs / (style.cut || 5)));
    plan[i] = await fetchVisuals({
      query: scenes[i].query,
      count,
      media: style.media,
      format,
      used,
      dir,
      prefix: `vis_${i}`,
    });
    update(id, { visuals: plan, progress: 30 + Math.round((15 * (i + 1)) / scenes.length) });
  }
  log(id, "Visuais baixados.");

  // 4. Edição
  step(3, 45);
  const segments = [];
  for (let i = 0; i < scenes.length; i++) {
    const seg = `seg_${i}.mp4`;
    if (!fs.existsSync(path.join(dir, seg))) {
      await renderScene({
        jobDir: dir,
        index: i,
        visuals: plan[i],
        audio: path.join(`scene_${i}`, "audio.mp3"),
        narration: scenes[i].narration,
        style,
        format,
        out: seg,
      });
    }
    segments.push(seg);
    update(id, { progress: 45 + Math.round((40 * (i + 1)) / scenes.length) });
  }
  const music = mold.music && fs.existsSync(mold.music) ? mold.music : null;
  await concatScenes({ jobDir: dir, segments, music, musicVolume: mold.musicVolume ?? 0.12, out: "final.mp4" });
  log(id, "Vídeo montado.");

  // 5. Thumbnail
  step(4, 88);
  await makeThumbnail({ jobDir: dir, visual: plan[0]?.[0], text: v.script.thumbnailText, color: mold.thumbColor });
  log(id, "Thumbnail criada.");

  // 6. SEO
  step(5, 94);
  const s = v.script;
  const description = [
    s.description,
    mold.productLink ? `\n👉 ${mold.cta || "Saiba mais"}: ${mold.productLink}` : "",
    s.hashtags?.length ? "\n" + s.hashtags.join(" ") : "",
  ].filter(Boolean).join("\n").trim();
  const total = await duration("final.mp4", dir);
  v = update(id, {
    seo: { title: s.title, description, tags: s.tags },
    duration: total,
    status: "done",
    step: 6,
    progress: 100,
    upload: v.upload || { status: "pending" },
  });
  log(id, `Pronto! ${Math.round(total)}s de vídeo.`);

  // 7. Upload automático
  if (mold.autoUpload && mold.channelId) await uploadVideo(id, { privacy: mold.privacy || "private" });
}

export async function uploadVideo(id, { privacy = "private", publishAt, channelId } = {}) {
  const v = videos.get(id);
  const mold = molds.get(v.moldId);
  const target = channelId || mold?.channelId;
  if (!target) throw new Error("Escolha um canal conectado para enviar.");
  update(id, { upload: { status: "uploading" } });
  log(id, "Enviando para o YouTube…");
  try {
    const dir = jobDir(id);
    const r = await upload({
      channelId: target,
      file: path.join(dir, "final.mp4"),
      thumb: path.join(dir, "thumb.jpg"),
      title: v.seo.title,
      description: v.seo.description,
      tags: v.seo.tags,
      privacy,
      publishAt,
    });
    update(id, { upload: { status: "uploaded", ...r, channelId: target, privacy, publishAt: publishAt || null, at: Date.now() } });
    log(id, `Enviado: ${r.url}${r.thumbError ? " (thumbnail não aceita: " + r.thumbError + ")" : ""}`);
  } catch (err) {
    update(id, { upload: { status: "error", error: err.message } });
    log(id, "Falha no upload: " + err.message);
    throw err;
  }
}
