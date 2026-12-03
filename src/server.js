import fs from "node:fs";
import path from "node:path";
import express from "express";
import { ROOT, DATA_DIR, OUTPUT_DIR, settings, molds, ideas, videos, channels, styles, newId } from "./store.js";
import { listVoices } from "./tts.js";
import { allStyles, normalizeStyle } from "./styles.js";
import { sampleFrames } from "./media.js";
import { learnStyle } from "./ai.js";
import { hunt, authUrl, finishAuth, channelStats, REDIRECT_PATH } from "./youtube.js";
import { enqueue, retry, resumeOnBoot, uploadVideo, jobDir, STEPS } from "./producer.js";

const PORT = Number(process.env.PORT) || 4545;
const BASE_URL = `http://localhost:${PORT}`;
const ASSETS = path.join(DATA_DIR, "assets");
fs.mkdirSync(ASSETS, { recursive: true });

const app = express();
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(ROOT, "public")));
app.use("/media", express.static(OUTPUT_DIR));

const wrap = (fn) => async (req, res) => {
  try {
    res.json((await fn(req, res)) ?? { ok: true });
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: err.message || String(err) });
  }
};

// Recebe um arquivo enviado como corpo bruto (sem multipart) e grava em disco.
function receiveFile(req, dir) {
  const name = (req.get("x-filename") || "arquivo").replace(/[^\w.\-]+/g, "_");
  const dest = path.join(dir, `${newId()}_${name}`);
  return new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(dest);
    req.pipe(ws);
    ws.on("finish", () => resolve(dest));
    ws.on("error", reject);
    req.on("error", reject);
  });
}

// ---------- Configurações ----------
const SECRET = ["anthropicKey", "youtubeKey", "pexelsKey", "googleClientSecret"];
app.get("/api/settings", wrap(() => {
  const s = settings.get();
  const out = { ...s, redirectUri: BASE_URL + REDIRECT_PATH };
  for (const k of SECRET) out[k] = s[k] ? "••••" + s[k].slice(-4) : "";
  return out;
}));
app.post("/api/settings", wrap((req) => {
  const patch = {};
  for (const [k, v] of Object.entries(req.body)) {
    if (SECRET.includes(k) && String(v).startsWith("••••")) continue; // não alterado
    patch[k] = typeof v === "string" ? v.trim() : v;
  }
  settings.set(patch);
}));

// ---------- Ideias ----------
app.post("/api/hunt", wrap((req) => hunt(req.body)));
app.get("/api/ideas", wrap(() => ideas.all()));
app.post("/api/ideas", wrap((req) => ideas.upsert({ ...req.body, savedAt: Date.now() })));
app.delete("/api/ideas/:id", wrap((req) => ideas.remove(req.params.id)));

// ---------- Moldes e estilos ----------
app.get("/api/molds", wrap(() => molds.all()));
app.post("/api/molds", wrap((req) => molds.upsert(req.body)));
app.delete("/api/molds/:id", wrap((req) => molds.remove(req.params.id)));
app.get("/api/voices", wrap(() => listVoices()));
app.get("/api/styles", wrap(() => allStyles()));
app.post("/api/styles", wrap((req) => styles.upsert(normalizeStyle(req.body))));
app.delete("/api/styles/:id", wrap((req) => styles.remove(req.params.id)));
app.post("/api/styles/learn", wrap(async (req) => {
  const file = await receiveFile(req, ASSETS);
  const tmp = path.join(ASSETS, "frames_" + newId());
  try {
    const { frames, total } = await sampleFrames(file, tmp, 6);
    const learned = await learnStyle({ frames, totalSeconds: total, hint: decodeURIComponent(req.get("x-hint") || "") });
    return styles.upsert(normalizeStyle({ ...learned, learnedFrom: path.basename(file) }));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(file, { force: true });
  }
}));
app.post("/api/assets", wrap(async (req) => ({ path: await receiveFile(req, ASSETS) })));

// ---------- Produção ----------
app.get("/api/steps", wrap(() => STEPS));
app.get("/api/videos", wrap(() => videos.all()));
app.post("/api/videos", wrap((req) => {
  const { moldId, topics = [], reference } = req.body;
  if (!molds.get(moldId)) throw new Error("Escolha um molde.");
  const list = topics.map((t) => String(t).trim()).filter(Boolean);
  if (!list.length) throw new Error("Escreva pelo menos um tema.");
  return list.map((topic) => enqueue({ moldId, topic, reference }));
}));
app.post("/api/videos/:id/retry", wrap((req) => retry(req.params.id)));
app.put("/api/videos/:id/seo", wrap((req) => {
  const v = videos.get(req.params.id);
  return videos.upsert({ id: v.id, seo: { ...v.seo, ...req.body } });
}));
app.post("/api/videos/:id/upload", wrap((req) => uploadVideo(req.params.id, req.body)));
app.delete("/api/videos/:id", wrap((req) => {
  const v = videos.get(req.params.id);
  if (v?.status === "running") throw new Error("Esse vídeo está sendo produzido agora.");
  fs.rmSync(jobDir(req.params.id), { recursive: true, force: true });
  videos.remove(req.params.id);
}));

// ---------- Canais / OAuth / Painel ----------
const publicChannel = ({ tokens, ...c }) => c;
app.get("/api/channels", wrap(() => channels.all().map(publicChannel)));
app.delete("/api/channels/:id", wrap((req) => channels.remove(req.params.id)));
app.put("/api/channels/:id/manual", wrap((req) => {
  const c = channels.get(req.params.id);
  return publicChannel(channels.upsert({ id: c.id, manual: { ...c.manual, ...req.body } }));
}));
app.get("/api/auth/youtube", (req, res) => {
  try {
    res.redirect(authUrl(BASE_URL));
  } catch (err) {
    res.status(400).send(err.message);
  }
});
app.get(REDIRECT_PATH, async (req, res) => {
  try {
    if (req.query.error) throw new Error(String(req.query.error));
    const title = await finishAuth(BASE_URL, String(req.query.code));
    res.redirect(`/#painel?conectado=${encodeURIComponent(title)}`);
  } catch (err) {
    res.status(400).send(`Falha ao conectar: ${err.message}. <a href="/">Voltar</a>`);
  }
});

const statsCache = new Map();
app.get("/api/dashboard", wrap(async (req) => {
  const days = Number(req.query.days) || 28;
  const out = [];
  for (const c of channels.all()) {
    const key = `${c.id}:${days}`;
    const hit = statsCache.get(key);
    let stats;
    if (hit && !req.query.refresh && Date.now() - hit.at < 3600e3) stats = hit.stats;
    else {
      try {
        stats = await channelStats(c.id, days);
        statsCache.set(key, { at: Date.now(), stats });
      } catch (err) {
        stats = { id: c.id, title: c.title, thumbnail: c.thumbnail, errors: [err.message], daily: [], period: {} };
      }
    }
    const produced = videos.all().filter((v) => v.upload?.channelId === c.id && v.upload.status === "uploaded").length;
    out.push({ ...stats, manual: c.manual || {}, produced });
  }
  return out;
}));

// Atualiza as métricas uma vez por dia enquanto o app estiver aberto.
setInterval(() => statsCache.clear(), 24 * 3600e3);

app.listen(PORT, "127.0.0.1", () => {
  console.log(`Faro Studio rodando em ${BASE_URL}`);
  resumeOnBoot();
});
