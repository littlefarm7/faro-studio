// Edição: busca de visuais (Pexels), montagem das cenas com FFmpeg, thumbnail.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import ffmpegPath from "ffmpeg-static";
import ffprobe from "ffprobe-static";
import { settings } from "./store.js";

const FPS = 30;

export function run(bin, args, cwd) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { cwd, windowsHide: true });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => {
      err += d;
      if (err.length > 20000) err = err.slice(-20000);
    });
    p.on("error", reject);
    p.on("close", (code) =>
      code === 0 ? resolve(out) : reject(new Error(`${path.basename(bin)} falhou (${code}):\n${err.slice(-1500)}`)),
    );
  });
}

export const ffmpeg = (args, cwd) => run(ffmpegPath, ["-y", "-hide_banner", "-loglevel", "error", ...args], cwd);

export async function duration(file, cwd) {
  const out = await run(
    ffprobe.path,
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file],
    cwd,
  );
  return parseFloat(out.trim()) || 0;
}

export function dims(format) {
  return format === "9:16" ? { W: 1080, H: 1920 } : { W: 1920, H: 1080 };
}

// ---------- Fontes ----------
const FONT_CANDIDATES = {
  body: [
    "C:/Windows/Fonts/arialbd.ttf",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  ],
  thumb: [
    "C:/Windows/Fonts/impact.ttf",
    "/System/Library/Fonts/Supplemental/Impact.ttf",
    "C:/Windows/Fonts/arialbd.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  ],
};

export function prepareFonts(jobDir) {
  const s = settings.get();
  for (const kind of ["body", "thumb"]) {
    const custom = kind === "body" ? s.fontPath : s.thumbFontPath;
    const src = [custom, ...FONT_CANDIDATES[kind]].find((f) => f && fs.existsSync(f));
    if (!src) throw new Error("Nenhuma fonte encontrada. Defina o caminho de uma fonte .ttf em Configurações.");
    fs.copyFileSync(src, path.join(jobDir, `${kind}.ttf`));
  }
}

// ---------- Pexels ----------
async function pexels(url) {
  const key = settings.get().pexelsKey;
  if (!key) return null;
  const res = await fetch(url, { headers: { Authorization: key } });
  if (!res.ok) throw new Error(`Pexels ${res.status}: ${await res.text()}`);
  return res.json();
}

async function download(url, dest) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download falhou (${res.status}) ${url}`);
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}

const GRADIENTS = [
  ["0x0f172a", "0x312e81"],
  ["0x1a1a2e", "0x7c2d12"],
  ["0x052e16", "0x0e7490"],
  ["0x3b0764", "0x9d174d"],
  ["0x111827", "0x374151"],
];

// Busca `count` visuais para a consulta, sem repetir os já usados no vídeo.
export async function fetchVisuals({ query, count, media, format, used, dir, prefix }) {
  const orientation = format === "9:16" ? "portrait" : "landscape";
  const q = encodeURIComponent(query);
  const results = [];
  try {
    if (media === "video") {
      const data = await pexels(`https://api.pexels.com/videos/search?query=${q}&per_page=40&orientation=${orientation}`);
      for (const v of data?.videos || []) {
        if (used.has(`v${v.id}`)) continue;
        const files = (v.video_files || [])
          .filter((f) => f.file_type === "video/mp4" && Math.min(f.width, f.height) >= 720)
          .sort((a, b) => Math.min(a.width, a.height) - Math.min(b.width, b.height));
        if (!files.length) continue;
        used.add(`v${v.id}`);
        results.push({ type: "video", url: files[0].link });
        if (results.length >= count) break;
      }
    }
    if (results.length < count) {
      const data = await pexels(`https://api.pexels.com/v1/search?query=${q}&per_page=40&orientation=${orientation}`);
      for (const p of data?.photos || []) {
        if (used.has(`p${p.id}`)) continue;
        used.add(`p${p.id}`);
        results.push({ type: "photo", url: p.src.large2x || p.src.original });
        if (results.length >= count) break;
      }
    }
  } catch (err) {
    console.warn("Pexels:", err.message);
  }
  const out = [];
  for (let i = 0; i < count; i++) {
    const r = results[i % Math.max(results.length, 1)];
    if (!r) {
      out.push({ type: "gradient", colors: GRADIENTS[(used.size + i) % GRADIENTS.length] });
      continue;
    }
    const file = path.join(dir, `${prefix}_${i}.${r.type === "video" ? "mp4" : "jpg"}`);
    if (!fs.existsSync(file)) await download(r.url, file);
    out.push({ type: r.type, file: path.basename(file) });
  }
  return out;
}

// ---------- Legendas ----------
function wrap(text, maxChars) {
  const lines = [];
  let line = "";
  for (const w of text.split(/\s+/)) {
    if ((line + " " + w).trim().length > maxChars && line) {
      lines.push(line);
      line = w;
    } else line = (line + " " + w).trim();
  }
  if (line) lines.push(line);
  return lines.join("\n");
}

function chunks(text, words) {
  const all = text.split(/\s+/).filter(Boolean);
  const out = [];
  for (let i = 0; i < all.length; i += words) out.push(all.slice(i, i + words).join(" "));
  return out;
}

const hex = (c) => "0x" + String(c || "#FFFFFF").replace("#", "");

// ---------- Cena ----------
const motionFor = (style, i) => {
  if (style.motion !== "alternate") return style.motion;
  return ["zoomin", "pan", "zoomout"][i % 3];
};

function zoomExpr(kind, fr) {
  switch (kind) {
    case "zoomout":
      return `z='1.18-0.18*on/${fr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`;
    case "pan":
      return `z='1.15':x='(iw-iw/zoom)*on/${fr}':y='ih/2-(ih/zoom/2)'`;
    default:
      return `z='1+0.18*on/${fr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`;
  }
}

/**
 * Renderiza uma cena: visuais + narração + legendas + cor do estilo.
 * Tudo acontece dentro de jobDir (cwd do FFmpeg), para não precisar escapar caminhos.
 */
export async function renderScene({ jobDir, index, visuals, audio, narration, style, format, out }) {
  const { W, H } = dims(format);
  const speech = await duration(audio, jobDir);
  const D = +(speech + 0.35).toFixed(3);
  const n = visuals.length;
  const di = +(D / n).toFixed(3);
  const fr = Math.max(1, Math.round(di * FPS));

  const args = [];
  const graph = [];
  visuals.forEach((v, k) => {
    const norm = `setsar=1,format=yuv420p,fps=${FPS},trim=duration=${di},setpts=PTS-STARTPTS`;
    if (v.type === "gradient") {
      args.push("-f", "lavfi", "-t", `${di}`, "-i",
        `gradients=s=${W}x${H}:c0=${v.colors[0]}:c1=${v.colors[1]}:speed=0.02:rate=${FPS}`);
      graph.push(`[${k}:v]${norm}[v${k}]`);
    } else if (v.type === "video") {
      args.push("-stream_loop", "-1", "-t", `${di}`, "-i", v.file);
      graph.push(`[${k}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},${norm}[v${k}]`);
    } else if (style.blurBg) {
      args.push("-loop", "1", "-framerate", `${FPS}`, "-t", `${di}`, "-i", v.file);
      graph.push(
        `[${k}:v]split[a${k}][b${k}];` +
          `[a${k}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=25:2[bg${k}];` +
          `[b${k}]scale=${W}:${H}:force_original_aspect_ratio=decrease[fg${k}];` +
          `[bg${k}][fg${k}]overlay=(W-w)/2:(H-h)/2,${norm}[v${k}]`,
      );
    } else if (motionFor(style, index * 7 + k) === "none") {
      args.push("-loop", "1", "-framerate", `${FPS}`, "-t", `${di}`, "-i", v.file);
      graph.push(`[${k}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},${norm}[v${k}]`);
    } else {
      args.push("-i", v.file);
      const m = motionFor(style, index * 7 + k);
      graph.push(
        `[${k}:v]scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},` +
          `zoompan=${zoomExpr(m, fr)}:d=${fr}:s=${W}x${H}:fps=${FPS},${norm}[v${k}]`,
      );
    }
  });
  args.push("-i", audio);

  const post = [];
  const g = style.grade || {};
  post.push(`eq=contrast=${g.contrast ?? 1}:saturation=${g.saturation ?? 1}:brightness=${g.brightness ?? 0}:gamma=${g.gamma ?? 1}`);
  if (g.gray) post.push("hue=s=0");
  if (g.hue) post.push(`hue=h=${g.hue}`);
  if (style.grain) post.push(`noise=alls=${Math.round(style.grain)}:allf=t`);
  if (style.vignette) post.push("vignette=PI/5");
  if (style.tint?.color) post.push(`drawbox=x=0:y=0:w=iw:h=ih:color=${hex(style.tint.color)}@${style.tint.opacity ?? 0.15}:t=fill`);
  if (style.letterbox) {
    post.push("drawbox=x=0:y=0:w=iw:h=ih*0.1:color=black:t=fill");
    post.push("drawbox=x=0:y=ih*0.9:w=iw:h=ih*0.1:color=black:t=fill");
  }

  // Legendas: blocos de N palavras, tempo proporcional ao tamanho do texto
  const s = style.sub || {};
  const fs_ = Math.round(Math.min(W, H) * (s.size || 0.055));
  const maxChars = Math.max(8, Math.floor((W * 0.86) / (fs_ * (s.upper ? 0.68 : 0.56))));
  const parts = chunks(narration, s.words || 6);
  const totalChars = parts.reduce((a, p) => a + p.length + 1, 0) || 1;
  let t = 0.05;
  const vertical = format === "9:16";
  const y =
    s.position === "center"
      ? "(h-text_h)/2"
      : vertical
        ? "h*0.72-text_h/2"
        : `h-text_h-h*${style.letterbox ? 0.13 : 0.08}`;
  parts.forEach((p, j) => {
    const len = ((p.length + 1) / totalChars) * speech;
    const subFile = `sub_${index}_${j}.txt`;
    fs.writeFileSync(path.join(jobDir, subFile), wrap(s.upper ? p.toUpperCase() : p, maxChars));
    let dt =
      `drawtext=fontfile=body.ttf:textfile=${subFile}:expansion=none:fontsize=${fs_}:fontcolor=${hex(s.color)}` +
      `:borderw=${s.outline ?? 4}:bordercolor=black:line_spacing=${Math.round(fs_ * 0.2)}` +
      `:x=(w-text_w)/2:y=${y}:enable='between(t,${t.toFixed(2)},${(t + len).toFixed(2)})'`;
    if (s.box) dt += `:box=1:boxcolor=${hex(s.boxColor)}@0.65:boxborderw=${Math.round(fs_ * 0.35)}`;
    post.push(dt);
    t += len;
  });
  if (style.fade) {
    post.push(`fade=t=in:st=0:d=${style.fade}`);
    post.push(`fade=t=out:st=${Math.max(0, D - style.fade).toFixed(2)}:d=${style.fade}`);
  }

  graph.push(`${visuals.map((_, k) => `[v${k}]`).join("")}concat=n=${n}:v=1:a=0[cat]`);
  graph.push(`[cat]${post.join(",")}[vout]`);
  const graphFile = `graph_${index}.txt`;
  fs.writeFileSync(path.join(jobDir, graphFile), graph.join(";\n"));

  await ffmpeg(
    [
      ...args,
      "-filter_complex_script", graphFile,
      "-map", "[vout]", "-map", `${n}:a`,
      "-af", "apad", "-t", `${D}`,
      "-r", `${FPS}`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-ac", "2",
      out,
    ],
    jobDir,
  );
  return D;
}

export async function concatScenes({ jobDir, segments, music, musicVolume = 0.12, out }) {
  fs.writeFileSync(path.join(jobDir, "list.txt"), segments.map((s) => `file '${s}'`).join("\n"));
  const joined = music ? "joined.mp4" : out;
  await ffmpeg(["-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "-movflags", "+faststart", joined], jobDir);
  if (music) {
    await ffmpeg(
      [
        "-i", joined, "-stream_loop", "-1", "-i", music,
        "-filter_complex", `[1:a]volume=${musicVolume}[m];[0:a][m]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]`,
        "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", out,
      ],
      jobDir,
    );
  }
}

// ---------- Thumbnail ----------
export async function makeThumbnail({ jobDir, visual, text, color = "#FFE600", out = "thumb.jpg" }) {
  let src;
  if (visual?.type === "photo") src = visual.file;
  else if (visual?.type === "video") {
    src = "thumb_src.jpg";
    await ffmpeg(["-ss", "1", "-i", visual.file, "-frames:v", "1", src], jobDir);
  } else {
    src = "thumb_src.png";
    const c = visual?.colors || GRADIENTS[0];
    await ffmpeg(["-f", "lavfi", "-i", `gradients=s=1280x720:c0=${c[0]}:c1=${c[1]}`, "-frames:v", "1", src], jobDir);
  }
  const words = String(text || "").toUpperCase();
  fs.writeFileSync(path.join(jobDir, "thumb.txt"), wrap(words, 14));
  const lines = Math.max(1, wrap(words, 14).split("\n").length);
  const size = Math.min(150, Math.floor(560 / lines));
  const vf = [
    "scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720",
    "eq=contrast=1.2:saturation=1.35",
    "vignette=PI/4",
    `drawbox=x=0:y=0:w=24:h=ih:color=${hex(color)}:t=fill`,
    `drawtext=fontfile=thumb.ttf:textfile=thumb.txt:expansion=none:fontsize=${size}:fontcolor=${hex(color)}` +
      `:borderw=12:bordercolor=black:line_spacing=6:x=70:y=(h-text_h)/2`,
  ].join(",");
  await ffmpeg(["-i", src, "-vf", vf, "-frames:v", "1", "-q:v", "2", out], jobDir);
  return out;
}

// Tira N quadros de um vídeo de referência (para aprender o estilo).
export async function sampleFrames(videoFile, dir, count = 6) {
  fs.mkdirSync(dir, { recursive: true });
  const total = await duration(videoFile, dir);
  const frames = [];
  for (let i = 0; i < count; i++) {
    const at = ((i + 0.5) / count) * total;
    const name = `ref_${i}.jpg`;
    await ffmpeg(["-ss", at.toFixed(2), "-i", videoFile, "-frames:v", "1", "-vf", "scale=768:-2", "-q:v", "4", name], dir);
    frames.push(path.join(dir, name));
  }
  return { frames, total };
}
