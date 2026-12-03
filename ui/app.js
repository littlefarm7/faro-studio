// ---------- utilidades ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (n) => new Intl.NumberFormat("pt-BR", { notation: n >= 10000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(n || 0);
const money = (n, cur = "USD") => new Intl.NumberFormat("pt-BR", { style: "currency", currency: cur }).format(n || 0);
const ago = (d) => {
  const days = Math.floor((Date.now() - new Date(d)) / 864e5);
  return days < 1 ? "hoje" : days === 1 ? "ontem" : days < 30 ? `há ${days} dias` : days < 365 ? `há ${Math.floor(days / 30)} meses` : `há ${Math.floor(days / 365)} anos`;
};

async function api(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: opts.body && !(opts.body instanceof Blob) ? { "content-type": "application/json", ...opts.headers } : opts.headers,
    body: opts.body && !(opts.body instanceof Blob) ? JSON.stringify(opts.body) : opts.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function toast(msg, bad = false) {
  const el = document.createElement("div");
  el.textContent = msg;
  if (bad) el.className = "bad";
  $("#toast").append(el);
  setTimeout(() => el.remove(), bad ? 7000 : 3500);
}

async function busy(btn, fn) {
  btn.disabled = true;
  try {
    return await fn();
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

// ---------- navegação ----------
const views = ["ideias", "moldes", "producao", "upload", "painel", "config"];
function route() {
  const [name, query] = location.hash.slice(1).split("?");
  const view = views.includes(name) ? name : "ideias";
  $$(".view").forEach((v) => v.classList.toggle("on", v.id === `view-${view}`));
  $$("#tabs a").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === `#${view}`));
  const params = new URLSearchParams(query || "");
  if (params.get("conectado")) toast(`Canal conectado: ${params.get("conectado")}`);
  loaders[view]?.();
}
window.addEventListener("hashchange", route);

const state = { molds: [], styles: [], voices: [], channels: [], steps: [], reference: null, hunt: null };

// ---------- IDEIAS ----------
let ideasTab = "results";
function ideaCard(v, saved) {
  const hot = v.multiplier >= 10;
  return `<article class="idea">
    <a class="thumb" href="${esc(v.url)}" target="_blank" rel="noopener">
      <img src="${esc(v.thumbnail)}" alt="" loading="lazy" />
      <span class="mult ${hot ? "hot" : ""}">${v.multiplier}x</span>
    </a>
    <div class="body">
      <h3>${esc(v.title)}</h3>
      <div class="meta"><span>${esc(v.channel)}</span><span>${num(v.subs)} inscritos</span></div>
      <div class="meta"><span>${num(v.views)} views</span><span>${num(v.viewsPerDay)}/dia</span><span>${ago(v.publishedAt)}</span></div>
      <div class="meta"><span>média do canal: ${num(v.channelAvg)}</span></div>
    </div>
    <div class="foot">
      ${saved ? `<button data-del-idea="${esc(v.id)}">Remover</button>` : `<button data-save-idea="${esc(v.videoId)}">Salvar</button>`}
      <button class="primary" data-use-idea="${esc(v.videoId)}">Produzir</button>
    </div>
  </article>`;
}

let huntItems = [];
let savedIdeas = [];
async function loadIdeas() {
  savedIdeas = await api("/api/ideas");
  $("#saved-count").textContent = savedIdeas.length ? `(${savedIdeas.length})` : "";
  renderIdeas();
}
function renderIdeas() {
  $$(".sub-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.ideas === ideasTab));
  const list = ideasTab === "saved" ? savedIdeas : huntItems;
  $("#hunt-results").innerHTML = list.length
    ? list.map((v) => ideaCard(v, ideasTab === "saved")).join("")
    : `<div class="empty" style="grid-column:1/-1">${ideasTab === "saved" ? "Nenhuma ideia salva ainda." : "Escreva um nicho e clique em Caçar."}</div>`;
  $("#hunt-more").innerHTML = ideasTab === "results" && state.hunt?.nextPageToken ? `<button id="more">Carregar mais</button>` : "";
}

$("#hunt-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const btn = $("button", e.target);
  const form = Object.fromEntries(new FormData(e.target));
  busy(btn, async () => {
    state.hunt = { ...form, nextPageToken: null };
    const r = await api("/api/hunt", { method: "POST", body: { ...form, days: +form.days } });
    huntItems = r.items;
    state.hunt.nextPageToken = r.nextPageToken;
    ideasTab = "results";
    renderIdeas();
    if (!r.items.length) toast("Nada encontrado nesse período.");
  });
});

document.addEventListener("click", async (e) => {
  const t = e.target.closest("button, [data-tab]");
  if (!t) return;
  if (t.dataset.ideas) {
    ideasTab = t.dataset.ideas;
    renderIdeas();
  }
  if (t.id === "more") {
    busy(t, async () => {
      const r = await api("/api/hunt", { method: "POST", body: { ...state.hunt, days: +state.hunt.days, pageToken: state.hunt.nextPageToken } });
      const seen = new Set(huntItems.map((x) => x.videoId));
      huntItems = [...huntItems, ...r.items.filter((x) => !seen.has(x.videoId))].sort((a, b) => b.multiplier - a.multiplier);
      state.hunt.nextPageToken = r.nextPageToken;
      renderIdeas();
    });
  }
  if (t.dataset.saveIdea) {
    const v = huntItems.find((x) => x.videoId === t.dataset.saveIdea);
    await api("/api/ideas", { method: "POST", body: v });
    toast("Ideia salva.");
    loadIdeas();
  }
  if (t.dataset.delIdea) {
    await api(`/api/ideas/${t.dataset.delIdea}`, { method: "DELETE" });
    loadIdeas();
  }
  if (t.dataset.useIdea) {
    const v = [...huntItems, ...savedIdeas].find((x) => x.videoId === t.dataset.useIdea);
    state.reference = { title: v.title, channel: v.channel, description: v.description, url: v.url, thumbnail: v.thumbnail };
    location.hash = "#producao";
  }
});

// ---------- MOLDES ----------
async function loadMolds() {
  [state.molds, state.styles, state.channels] = await Promise.all([api("/api/molds"), api("/api/styles"), api("/api/channels")]);
  $("#mold-list").innerHTML = state.molds.length
    ? state.molds
        .map((m) => {
          const st = state.styles.find((s) => s.id === m.styleId);
          const ch = state.channels.find((c) => c.id === m.channelId);
          return `<div class="tile">
            <h3>${esc(m.name)}</h3>
            <p>${esc(m.niche || "Sem nicho")}</p>
            <div class="tags">
              <span class="tag accent">${esc(st?.name || "Turbo")}</span>
              <span class="tag">${esc(m.format || "16:9")}</span>
              <span class="tag">${esc(m.minutes || 8)} min</span>
              <span class="tag">${esc((m.voice || "").replace("Neural", ""))}</span>
              ${ch ? `<span class="tag">📺 ${esc(ch.title)}</span>` : ""}
              ${m.autoUpload ? `<span class="tag accent">upload automático</span>` : ""}
            </div>
            <div class="foot">
              <button data-edit-mold="${esc(m.id)}">Editar</button>
              <button class="danger" data-del-mold="${esc(m.id)}">Excluir</button>
            </div>
          </div>`;
        })
        .join("")
    : `<div class="empty" style="grid-column:1/-1">Crie o primeiro molde para começar a produzir.</div>`;

  $("#style-list").innerHTML = state.styles
    .map((s) => {
      const g = s.grade || {};
      const filter = `contrast(${g.contrast ?? 1}) saturate(${g.gray ? 0 : g.saturation ?? 1}) brightness(${1 + (g.brightness ?? 0)})`;
      const tint = s.tint ? s.tint.color : "#334155";
      return `<div class="tile">
        <div class="swatch" style="background:linear-gradient(135deg, ${esc(tint)}, #0f172a 70%);filter:${filter};color:${esc(s.sub?.color)};-webkit-text-stroke:1px #000">
          ${s.sub?.upper ? "LEGENDA" : "Legenda"}
        </div>
        <h3>${esc(s.name)}</h3>
        <p>${esc(s.description || "")}</p>
        <div class="tags">
          <span class="tag">${s.media === "video" ? "clipes" : "fotos"}</span>
          <span class="tag">corte ${s.cut}s</span>
          <span class="tag">${esc(s.motion)}</span>
          ${s.builtin ? "" : `<span class="tag accent">aprendido</span>`}
        </div>
        ${s.builtin ? "" : `<div class="foot"><button class="danger" data-del-style="${esc(s.id)}">Excluir</button></div>`}
      </div>`;
    })
    .join("");
}

async function ensureVoices() {
  if (!state.voices.length) state.voices = await api("/api/voices").catch(() => []);
}

async function openMold(m = {}) {
  await ensureVoices();
  const voices = state.voices.length ? state.voices : [{ id: "pt-BR-AntonioNeural", locale: "pt-BR", gender: "Male" }];
  const opt = (list, val, label = (x) => x.name) => list.map((x) => `<option value="${esc(x.id)}" ${x.id === val ? "selected" : ""}>${esc(label(x))}</option>`).join("");
  const f = $("#dlg-form");
  f.innerHTML = `
    <h2>${m.id ? "Editar molde" : "Novo molde"}</h2>
    <div class="two">
      <label>Nome do molde <input name="name" required value="${esc(m.name)}" placeholder="Canal de mistérios" /></label>
      <label>Nicho <input name="niche" value="${esc(m.niche)}" placeholder="mistérios e casos reais" /></label>
    </div>
    <div class="three">
      <label>Idioma <input name="language" value="${esc(m.language || "português do Brasil")}" /></label>
      <label>Tom <input name="tone" value="${esc(m.tone || "")}" placeholder="sombrio e intrigante" /></label>
      <label>Público <input name="audience" value="${esc(m.audience || "")}" placeholder="adultos 25-45" /></label>
    </div>
    <div class="three">
      <label>Formato <select name="format">
        <option value="16:9" ${m.format !== "9:16" ? "selected" : ""}>Horizontal 16:9</option>
        <option value="9:16" ${m.format === "9:16" ? "selected" : ""}>Shorts 9:16</option>
      </select></label>
      <label>Duração (min) <input name="minutes" type="number" min="0.5" step="0.5" value="${esc(m.minutes || 8)}" /></label>
      <label>Estilo de edição <select name="styleId">${opt(state.styles, m.styleId || "turbo")}</select></label>
    </div>
    <div class="three">
      <label>Voz <select name="voice">${opt(voices, m.voice || "pt-BR-AntonioNeural", (v) => `${v.id} · ${v.gender === "Female" ? "F" : "M"}`)}</select></label>
      <label>Velocidade da voz <input name="voiceRate" value="${esc(m.voiceRate || "+5%")}" placeholder="+5%" /></label>
      <label>Cor da thumbnail <input name="thumbColor" type="color" value="${esc(m.thumbColor || "#FFE600")}" /></label>
    </div>
    <div class="two">
      <label>Chamada final / produto <input name="cta" value="${esc(m.cta || "")}" placeholder="Conheça meu e-book" /></label>
      <label>Link do produto <input name="productLink" value="${esc(m.productLink || "")}" placeholder="https://…" /></label>
    </div>
    <label>Instruções extras para o roteiro <textarea name="instructions" rows="3" placeholder="Sempre terminar com uma pergunta para os comentários…">${esc(m.instructions || "")}</textarea></label>
    <div class="two">
      <label>Música de fundo (mp3, opcional)
        <input type="file" id="music-file" accept="audio/*" />
        <small id="music-name">${m.music ? "Atual: " + esc(m.music.split(/[\\/]/).pop()) : "Nenhuma"}</small>
      </label>
      <label>Volume da música <input name="musicVolume" type="number" min="0" max="1" step="0.02" value="${esc(m.musicVolume ?? 0.12)}" /></label>
    </div>
    <fieldset>
      <legend>Postagem</legend>
      <div class="two">
        <label>Canal do YouTube <select name="channelId"><option value="">— nenhum —</option>${opt(state.channels.map((c) => ({ id: c.id, name: c.title })), m.channelId)}</select></label>
        <label>Visibilidade padrão <select name="privacy">
          ${["private", "unlisted", "public"].map((p) => `<option ${m.privacy === p ? "selected" : ""} value="${p}">${{ private: "Privado", unlisted: "Não listado", public: "Público" }[p]}</option>`).join("")}
        </select></label>
      </div>
      <label class="check"><input type="checkbox" name="autoUpload" ${m.autoUpload ? "checked" : ""} /> Enviar automaticamente quando o vídeo ficar pronto</label>
    </fieldset>
    <div class="actions"><button value="cancel" formnovalidate>Cancelar</button><button class="primary" value="ok">Salvar molde</button></div>`;
  let music = m.music || "";
  $("#music-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    $("#music-name").textContent = "Enviando…";
    const r = await api("/api/assets", { method: "POST", body: file, headers: { "x-filename": encodeURIComponent(file.name) } });
    music = r.path;
    $("#music-name").textContent = "Atual: " + file.name;
  });
  const dlg = $("#dlg");
  dlg.returnValue = "";
  dlg.showModal();
  dlg.onclose = async () => {
    if (dlg.returnValue !== "ok") return;
    const data = Object.fromEntries(new FormData(f));
    data.autoUpload = !!data.autoUpload;
    data.minutes = +data.minutes;
    data.musicVolume = +data.musicVolume;
    data.music = music;
    if (m.id) data.id = m.id;
    try {
      await api("/api/molds", { method: "POST", body: data });
      toast("Molde salvo.");
      loadMolds();
    } catch (err) {
      toast(err.message, true);
    }
  };
}

$("#new-mold").addEventListener("click", () => openMold());
document.addEventListener("click", async (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.editMold) openMold(state.molds.find((m) => m.id === t.dataset.editMold));
  if (t.dataset.delMold && confirm("Excluir este molde?")) {
    await api(`/api/molds/${t.dataset.delMold}`, { method: "DELETE" });
    loadMolds();
  }
  if (t.dataset.delStyle && confirm("Excluir este estilo?")) {
    await api(`/api/styles/${t.dataset.delStyle}`, { method: "DELETE" });
    loadMolds();
  }
});

$("#learn-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  const hint = prompt("Quer descrever algo do estilo? (opcional)") || "";
  toast("Analisando o vídeo de referência… isso leva cerca de 1 minuto.");
  try {
    const s = await api("/api/styles/learn", {
      method: "POST",
      body: file,
      headers: { "x-filename": encodeURIComponent(file.name), "x-hint": encodeURIComponent(hint) },
    });
    toast(`Estilo aprendido: ${s.name}`);
    loadMolds();
  } catch (err) {
    toast(err.message, true);
  }
});

// ---------- PRODUÇÃO ----------
async function loadProduction() {
  [state.molds, state.steps] = await Promise.all([api("/api/molds"), state.steps.length ? state.steps : api("/api/steps")]);
  const sel = $("#produce-mold");
  const current = sel.value;
  sel.innerHTML = state.molds.length
    ? state.molds.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join("")
    : `<option value="">Crie um molde primeiro</option>`;
  if (current) sel.value = current;
  const ref = state.reference;
  $("#produce-ref").hidden = !ref;
  if (ref) {
    $("#produce-ref").innerHTML = `<img src="${esc(ref.thumbnail)}" alt="" /><div><small>Inspirado em</small><br /><b>${esc(ref.title)}</b><br /><small>${esc(ref.channel)}</small></div><button type="button" id="clear-ref">Remover</button>`;
    const ta = $("#produce-form textarea");
    if (!ta.value.trim()) ta.value = ref.title;
  }
  renderQueue();
}

$("#produce-form").addEventListener("click", (e) => {
  if (e.target.id === "clear-ref") {
    state.reference = null;
    loadProduction();
  }
});
$("#produce-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const btn = $("button.primary", e.target);
  busy(btn, async () => {
    const topics = e.target.topics.value.split("\n");
    const r = await api("/api/videos", { method: "POST", body: { moldId: e.target.moldId.value, topics, reference: state.reference } });
    toast(`${r.length} vídeo(s) na fila.`);
    e.target.topics.value = "";
    state.reference = null;
    loadProduction();
  });
});

function stepsHtml(v) {
  return `<div class="steps">${state.steps
    .slice(0, 6)
    .map((s, i) => {
      const cls = v.status === "done" || i < v.step ? "done" : i === v.step && v.status === "running" ? "now" : "";
      return `<span class="step ${cls}">${s}</span>`;
    })
    .join("")}</div>`;
}

let videosCache = [];
async function renderQueue() {
  videosCache = await api("/api/videos");
  const statusLabel = { queued: "Na fila", running: "Produzindo", done: "Pronto", error: "Erro" };
  $("#queue").innerHTML = videosCache.length
    ? videosCache
        .map(
          (v) => `<div class="job">
      <div class="poster">${v.status === "done" ? `<img src="/media/${esc(v.id)}/thumb.jpg?${v.updatedAt}" alt="" />` : esc(statusLabel[v.status])}</div>
      <div>
        <h3>${esc(v.title || v.topic)}</h3>
        <div class="meta"><span>${esc(state.molds.find((m) => m.id === v.moldId)?.name || "")}</span><span>${esc(statusLabel[v.status])}</span>${v.duration ? `<span>${Math.round(v.duration / 60)}min ${Math.round(v.duration % 60)}s</span>` : ""}</div>
        ${stepsHtml(v)}
        <div class="progress"><i style="width:${v.progress || 0}%"></i></div>
        ${v.error ? `<div class="err">${esc(v.error)}</div>` : ""}
        <details><summary>Registro</summary><pre class="log">${esc((v.log || []).join("\n"))}</pre></details>
      </div>
      <div class="side">
        ${v.status === "done" ? `<a class="btn primary" href="#upload">Ver / Upload</a>` : ""}
        ${v.status === "error" ? `<button data-retry="${esc(v.id)}">Tentar de novo</button>` : ""}
        ${v.status !== "running" ? `<button class="danger" data-del-video="${esc(v.id)}">Excluir</button>` : ""}
      </div>
    </div>`,
        )
        .join("")
    : `<div class="empty">Nenhum vídeo na fila.</div>`;
}

document.addEventListener("click", async (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.retry) {
    await api(`/api/videos/${t.dataset.retry}/retry`, { method: "POST" });
    renderQueue();
  }
  if (t.dataset.delVideo && confirm("Excluir este vídeo e os arquivos dele?")) {
    await busy(t, () => api(`/api/videos/${t.dataset.delVideo}`, { method: "DELETE" }));
    renderQueue();
    if (location.hash === "#upload") loadUploads();
  }
});

// atualiza a fila enquanto algo estiver sendo produzido
setInterval(() => {
  if (location.hash === "#producao" && videosCache.some((v) => v.status === "running" || v.status === "queued")) renderQueue();
}, 2500);

// ---------- UPLOAD ----------
async function loadUploads() {
  [state.molds, state.channels] = await Promise.all([api("/api/molds"), api("/api/channels")]);
  const list = (await api("/api/videos")).filter((v) => v.status === "done");
  $("#upload-list").innerHTML = list.length
    ? list
        .map((v) => {
          const mold = state.molds.find((m) => m.id === v.moldId);
          const up = v.upload || {};
          const st =
            up.status === "uploaded"
              ? `<span class="status ok">Enviado ✓ <a href="${esc(up.url)}" target="_blank" rel="noopener">${esc(up.url)}</a></span>${up.thumbError ? `<div class="err">Thumbnail não aceita: ${esc(up.thumbError)}</div>` : ""}`
              : up.status === "uploading"
                ? `<span class="status">Enviando…</span>`
                : up.status === "error"
                  ? `<span class="status bad">Falhou: ${esc(up.error)}</span>`
                  : `<span class="status">Ainda não enviado</span>`;
          return `<div class="up">
          <div>
            <video src="/media/${esc(v.id)}/final.mp4" controls preload="metadata"></video>
            <img class="th" src="/media/${esc(v.id)}/thumb.jpg?${v.updatedAt}" alt="Thumbnail" />
            <div class="row gap" style="margin-top:8px">
              <a class="btn" href="/media/${esc(v.id)}/final.mp4" download>Baixar vídeo</a>
              <a class="btn" href="/media/${esc(v.id)}/thumb.jpg" download>Baixar thumb</a>
            </div>
          </div>
          <form data-up-form="${esc(v.id)}">
            ${st}
            <label>Título <input name="title" maxlength="100" value="${esc(v.seo.title)}" /></label>
            <label>Descrição <textarea name="description" rows="7">${esc(v.seo.description)}</textarea></label>
            <label>Tags <small>separadas por vírgula</small><input name="tags" value="${esc((v.seo.tags || []).join(", "))}" /></label>
            <div class="inline">
              <label>Canal <select name="channelId">
                ${state.channels.length ? state.channels.map((c) => `<option value="${esc(c.id)}" ${c.id === (up.channelId || mold?.channelId) ? "selected" : ""}>${esc(c.title)}</option>`).join("") : `<option value="">Conecte um canal no Painel</option>`}
              </select></label>
              <label>Visibilidade <select name="privacy">
                ${["private", "unlisted", "public"].map((p) => `<option value="${p}" ${(mold?.privacy || "private") === p ? "selected" : ""}>${{ private: "Privado", unlisted: "Não listado", public: "Público" }[p]}</option>`).join("")}
              </select></label>
              <label>Agendar <small>(opcional)</small><input type="datetime-local" name="publishAt" /></label>
            </div>
            <div class="actions">
              <button type="button" data-save-seo="${esc(v.id)}">Salvar textos</button>
              <button class="primary big" data-upload="${esc(v.id)}" ${up.status === "uploading" ? "disabled" : ""}>Upload</button>
            </div>
          </form>
        </div>`;
        })
        .join("")
    : `<div class="empty">Nenhum vídeo pronto ainda. Produza um na aba Produção.</div>`;
}

function seoFrom(form) {
  return {
    title: form.title.value,
    description: form.description.value,
    tags: form.tags.value.split(",").map((t) => t.trim()).filter(Boolean),
  };
}
document.addEventListener("click", async (e) => {
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.saveSeo) {
    const form = t.closest("form");
    await busy(t, () => api(`/api/videos/${t.dataset.saveSeo}/seo`, { method: "PUT", body: seoFrom(form) }));
    toast("Textos salvos.");
  }
  if (t.dataset.upload) {
    e.preventDefault();
    const form = t.closest("form");
    if (!form.channelId.value) return toast("Conecte um canal na aba Painel primeiro.", true);
    await busy(t, async () => {
      await api(`/api/videos/${t.dataset.upload}/seo`, { method: "PUT", body: seoFrom(form) });
      toast("Enviando para o YouTube…");
      await api(`/api/videos/${t.dataset.upload}/upload`, {
        method: "POST",
        body: {
          channelId: form.channelId.value,
          privacy: form.privacy.value,
          publishAt: form.publishAt.value ? new Date(form.publishAt.value).toISOString() : undefined,
        },
      });
      toast("Vídeo enviado!");
    });
    loadUploads();
  }
});

// ---------- PAINEL ----------
function sparkline(rows, key, color = "#ffb020") {
  if (!rows.length) return "";
  const vals = rows.map((r) => +r[key] || 0);
  const max = Math.max(...vals, 1);
  const w = 600, h = 110;
  const pts = vals.map((v, i) => `${(i / Math.max(vals.length - 1, 1)) * w},${h - (v / max) * (h - 10) - 4}`).join(" ");
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Views por dia">
    <polyline points="0,${h} ${pts} ${w},${h}" fill="${color}22" stroke="none" />
    <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2.5" vector-effect="non-scaling-stroke" />
  </svg>`;
}

async function loadDashboard(refresh = false) {
  const days = $("#dash-days").value;
  $("#dash").innerHTML = `<div class="empty">Carregando métricas…</div>`;
  let data;
  try {
    data = await api(`/api/dashboard?days=${days}${refresh ? "&refresh=1" : ""}`);
  } catch (err) {
    $("#dash").innerHTML = `<div class="empty">${esc(err.message)}</div>`;
    return;
  }
  const sum = (k) => data.reduce((a, c) => a + (+c.period?.[k] || 0), 0);
  const manual = (k) => data.reduce((a, c) => a + (+c.manual?.[k] || 0), 0);
  $("#dash-totals").innerHTML = data.length
    ? `
    <div class="kpi"><b>${data.length}</b><span>canais</span></div>
    <div class="kpi"><b>${num(data.reduce((a, c) => a + (c.subscribers || 0), 0))}</b><span>inscritos no total</span></div>
    <div class="kpi"><b>${num(sum("views"))}</b><span>views em ${days} dias</span></div>
    <div class="kpi"><b>${money(sum("estimatedRevenue"))}</b><span>AdSense estimado</span></div>
    <div class="kpi"><b>${money(manual("sales"), "BRL")}</b><span>vendas</span></div>
    <div class="kpi"><b>${money(manual("partnerships"), "BRL")}</b><span>parcerias</span></div>`
    : "";
  $("#dash").innerHTML = data.length
    ? data
        .map(
          (c) => `<div class="chan">
      <header>
        ${c.thumbnail ? `<img src="${esc(c.thumbnail)}" alt="" />` : ""}
        <div><h3>${esc(c.title)}</h3><small>${c.produced || 0} vídeos enviados pelo app</small></div>
        <button class="danger" style="margin-left:auto" data-del-chan="${esc(c.id)}">Desconectar</button>
      </header>
      <div class="kpis">
        <div><b>${num(c.subscribers)}</b><span>inscritos</span></div>
        <div><b>${num(c.period?.views)}</b><span>views (${days}d)</span></div>
        <div><b>${num(Math.round((c.period?.estimatedMinutesWatched || 0) / 60))}h</b><span>horas assistidas</span></div>
        <div><b>+${num((c.period?.subscribersGained || 0) - (c.period?.subscribersLost || 0))}</b><span>inscritos (${days}d)</span></div>
        <div><b>${c.period?.estimatedRevenue != null ? money(c.period.estimatedRevenue) : "—"}</b><span>AdSense</span></div>
        <div><b>${num(c.totalViews)}</b><span>views totais</span></div>
      </div>
      <div class="chart">${sparkline(c.daily || [], "views")}</div>
      <form class="manual" data-manual="${esc(c.id)}">
        <label>Vendas (R$) <input name="sales" type="number" step="0.01" value="${esc(c.manual?.sales || 0)}" /></label>
        <label>Parcerias (R$) <input name="partnerships" type="number" step="0.01" value="${esc(c.manual?.partnerships || 0)}" /></label>
        <button>Salvar</button>
      </form>
      ${(c.errors || []).map((e) => `<div class="err">${esc(e)}</div>`).join("")}
    </div>`,
        )
        .join("")
    : `<div class="empty">Nenhum canal conectado. Clique em “Conectar canal” (precisa do OAuth configurado).</div>`;
}

$("#dash-refresh").addEventListener("click", () => loadDashboard(true));
$("#dash-days").addEventListener("change", () => loadDashboard());
document.addEventListener("submit", async (e) => {
  const id = e.target.dataset.manual;
  if (!id) return;
  e.preventDefault();
  await api(`/api/channels/${id}/manual`, {
    method: "PUT",
    body: { sales: +e.target.sales.value, partnerships: +e.target.partnerships.value },
  });
  toast("Valores salvos.");
  loadDashboard();
});
document.addEventListener("click", async (e) => {
  const t = e.target.closest("button");
  if (t?.dataset.delChan && confirm("Desconectar este canal do app?")) {
    await api(`/api/channels/${t.dataset.delChan}`, { method: "DELETE" });
    loadDashboard();
  }
});

// ---------- CONFIG ----------
async function loadSettings() {
  const s = await api("/api/settings");
  const f = $("#settings-form");
  for (const el of f.elements) if (el.name) el.value = s[el.name] || "";
  $("#redirect-uri").textContent = s.redirectUri;
}
$("#settings-form").addEventListener("submit", (e) => {
  e.preventDefault();
  busy($("button", e.target), async () => {
    await api("/api/settings", { method: "POST", body: Object.fromEntries(new FormData(e.target)) });
    toast("Configurações salvas.");
    loadSettings();
  });
});

$("#quit").addEventListener("click", async () => {
  if (!confirm("Fechar o Faro Studio? Vídeos em produção param e continuam quando você abrir de novo.")) return;
  await api("/api/quit", { method: "POST" }).catch(() => {});
  document.body.innerHTML = `<main><div class="empty">O Faro Studio foi fechado. Pode fechar esta janela.</div></main>`;
});

const loaders = {
  ideias: loadIdeas,
  moldes: loadMolds,
  producao: loadProduction,
  upload: loadUploads,
  painel: () => loadDashboard(),
  config: loadSettings,
};
route();
