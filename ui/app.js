// ---------- utilidades ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const num = (n) =>
  new Intl.NumberFormat("pt-BR", { notation: n >= 10000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(n || 0);
const money = (n, cur = "USD") => new Intl.NumberFormat("pt-BR", { style: "currency", currency: cur }).format(n || 0);
const ago = (d) => {
  const days = Math.floor((Date.now() - new Date(d)) / 864e5);
  if (days < 1) return "hoje";
  if (days === 1) return "ontem";
  if (days < 30) return `há ${days} dias`;
  if (days < 365) return `há ${Math.floor(days / 30)} meses`;
  return `há ${Math.floor(days / 365)} anos`;
};

async function api(url, opts = {}) {
  const isFile = opts.body instanceof Blob;
  const res = await fetch(url, {
    ...opts,
    headers: opts.body && !isFile ? { "content-type": "application/json", ...opts.headers } : opts.headers,
    body: opts.body && !isFile ? JSON.stringify(opts.body) : opts.body,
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
  setTimeout(() => el.remove(), bad ? 8000 : 3500);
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

const PRIVACY = { private: "Só eu (privado)", unlisted: "Quem tiver o link", public: "Todo mundo (público)" };

// ---------- navegação ----------
const views = ["inicio", "ideias", "canais", "publicar", "resultados", "ajustes"];
const state = { molds: [], styles: [], voices: [], channels: [], steps: [], reference: null, hunt: null, status: null };

function route() {
  const [name, query] = location.hash.slice(1).split("?");
  const view = views.includes(name) ? name : "inicio";
  $$(".view").forEach((v) => v.classList.toggle("on", v.id === `view-${view}`));
  $$("#tabs a").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === `#${view}`));
  const params = new URLSearchParams(query || "");
  if (params.get("conectado")) toast(`Canal conectado: ${params.get("conectado")}`);
  loaders[view]?.();
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", route);

// Um único lugar para os cliques (data-action="…").
const actions = {};
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-action]");
  if (!t) return;
  const fn = actions[t.dataset.action];
  if (fn) fn(t, e);
});

// ---------- INÍCIO ----------
async function loadHome() {
  const [status, molds, steps] = await Promise.all([api("/api/status"), api("/api/molds"), state.steps.length ? state.steps : api("/api/steps")]);
  state.status = status;
  state.molds = molds;
  state.steps = steps;
  renderSetup();

  const sel = $("#make-mold");
  const current = sel.value;
  sel.innerHTML = molds.length
    ? molds.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join("")
    : `<option value="">Crie um canal primeiro</option>`;
  if (current && molds.some((m) => m.id === current)) sel.value = current;

  const ref = state.reference;
  $("#make-ref").hidden = !ref;
  if (ref) {
    $("#make-ref").innerHTML = `<img src="${esc(ref.thumbnail)}" alt="" />
      <div class="grow"><span class="hint">Inspirado em</span><br /><b>${esc(ref.title)}</b></div>
      <button type="button" class="small" data-action="clear-ref">Tirar</button>`;
    if (!$("#topics").value.trim()) $("#topics").value = ref.title;
  }
  renderQueue();
}

function renderSetup() {
  const s = state.status;
  const steps = [
    {
      done: s.brainReady,
      text: s.brain === "opencode"
        ? "Instale o OpenCode (grátis) para o app escrever os roteiros."
        : "Coloque a chave do Claude para o app escrever os roteiros.",
      link: "#ajustes", label: "Abrir ajustes",
    },
    { done: s.channels > 0, text: "Crie seu primeiro canal: assunto, voz e visual.", action: "new-mold", label: "Criar canal" },
    { done: s.pexels, text: "Opcional: chave grátis do Pexels para usar fotos reais nos vídeos.", link: "#ajustes", label: "Colocar chave" },
  ];
  const pending = steps.filter((x) => !x.done);
  // Só o Pexels faltando não bloqueia: some a caixa quando o essencial está pronto.
  $("#setup").hidden = s.brainReady && s.channels > 0;
  if ($("#setup").hidden) return;
  $("#setup").innerHTML = `<h2>Antes do primeiro vídeo</h2>
    <ol class="steps-todo">${steps
      .map(
        (x) => `<li class="${x.done ? "done" : ""}"><span class="grow">${esc(x.text)}</span>${
          x.done ? "" : x.link ? `<a class="btn-secondary small" href="${x.link}">${x.label}</a>` : `<button type="button" class="small" data-action="${x.action}">${x.label}</button>`
        }</li>`,
      )
      .join("")}</ol>`;
  return pending;
}

actions["clear-ref"] = () => {
  state.reference = null;
  loadHome();
};

$("#make-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const btn = $("button[type=submit]", e.target);
  busy(btn, async () => {
    if (!state.molds.length) {
      openMold();
      throw new Error("Crie um canal primeiro.");
    }
    const topics = $("#topics").value.split("\n");
    const r = await api("/api/videos", { method: "POST", body: { moldId: $("#make-mold").value, topics, reference: state.reference } });
    toast(r.length === 1 ? "Vídeo na fila. Pode acompanhar aqui embaixo." : `${r.length} vídeos na fila.`);
    $("#topics").value = "";
    state.reference = null;
    loadHome();
  });
});

let videosCache = [];
function jobStatus(v) {
  if (v.status === "queued") return { cls: "run", text: "Na fila, já já começa" };
  if (v.status === "running") return { cls: "run", text: `Fazendo: ${state.steps[v.step] || "…"} (${v.step + 1} de 6)` };
  if (v.status === "done") return { cls: "ok", text: v.upload?.status === "uploaded" ? "Publicado" : "Pronto para publicar" };
  return { cls: "bad", text: "Deu erro" };
}

async function renderQueue() {
  videosCache = await api("/api/videos");
  const ready = videosCache.filter((v) => v.status === "done" && v.upload?.status !== "uploaded").length;
  $("#ready-count").hidden = !ready;
  $("#ready-count").textContent = ready;
  if (!videosCache.length) {
    $("#queue").innerHTML = `<div class="empty"><b>Nenhum vídeo ainda.</b><br />Escreva um assunto lá em cima e clique em Fazer vídeo.</div>`;
    return;
  }
  $("#queue").innerHTML = videosCache
    .map((v) => {
      const st = jobStatus(v);
      const mold = state.molds.find((m) => m.id === v.moldId);
      const mins = v.duration ? `${Math.floor(v.duration / 60)}min ${Math.round(v.duration % 60)}s` : "";
      return `<article class="job ${v.status}">
        <div class="poster">${v.status === "done" ? `<img src="/media/${esc(v.id)}/thumb.jpg?${v.updatedAt}" alt="Capa do vídeo" />` : esc(st.text.split(":")[0])}</div>
        <div>
          <h3>${esc(v.title || v.topic)}</h3>
          <p class="status ${st.cls}">${esc(st.text)}</p>
          <p class="hint">${esc(mold?.name || "")}${mins ? ` · ${mins}` : ""}</p>
          ${v.status === "running" || v.status === "queued" ? `<div class="bar" role="progressbar" aria-valuenow="${v.progress || 0}" aria-valuemin="0" aria-valuemax="100"><i style="width:${v.progress || 0}%"></i></div>` : ""}
          ${v.error ? `<p class="err">${esc(v.error)}</p>` : ""}
          <details><summary>Ver detalhes</summary><pre class="log">${esc((v.log || []).join("\n"))}</pre></details>
        </div>
        <div class="side">
          ${v.status === "done" && v.upload?.status !== "uploaded" ? `<a class="btn-primary" href="#publicar">Publicar</a>` : ""}
          ${v.upload?.status === "uploaded" ? `<a class="btn-secondary" href="${esc(v.upload.url)}" target="_blank" rel="noopener">Ver no YouTube</a>` : ""}
          ${v.status === "error" ? `<button type="button" data-action="retry" data-id="${esc(v.id)}">Tentar de novo</button>` : ""}
          ${v.status !== "running" ? `<button type="button" class="danger small" data-action="del-video" data-id="${esc(v.id)}">Apagar</button>` : ""}
        </div>
      </article>`;
    })
    .join("");
}

actions.retry = async (t) => {
  await api(`/api/videos/${t.dataset.id}/retry`, { method: "POST" });
  renderQueue();
};
actions["del-video"] = async (t) => {
  if (!confirm("Apagar este vídeo e os arquivos dele?")) return;
  await busy(t, () => api(`/api/videos/${t.dataset.id}`, { method: "DELETE" }));
  if (location.hash.startsWith("#publicar")) loadUploads();
  else renderQueue();
};

setInterval(() => {
  const onHome = !location.hash || location.hash.startsWith("#inicio");
  if (onHome && videosCache.some((v) => v.status === "running" || v.status === "queued")) renderQueue();
}, 2500);

// ---------- IDEIAS ----------
let ideasTab = "results";
let huntItems = [];
let savedIdeas = [];

function ideaCard(v, saved) {
  const fire = v.multiplier >= 10;
  return `<article class="card idea">
    <a class="thumb" href="${esc(v.url)}" target="_blank" rel="noopener" title="Abrir no YouTube">
      <img src="${esc(v.thumbnail)}" alt="" loading="lazy" />
      <span class="mult ${fire ? "fire" : ""}">${v.multiplier}x</span>
    </a>
    <div class="body">
      <h3>${esc(v.title)}</h3>
      <p class="meta">${num(v.views)} views ${ago(v.publishedAt)}. O canal costuma ter ${num(v.channelAvg)} por vídeo.</p>
      <p class="meta">${esc(v.channel)}, ${num(v.subs)} inscritos</p>
    </div>
    <div class="foot">
      <button type="button" class="btn-primary small" data-action="use-idea" data-id="${esc(v.videoId)}">Usar esta ideia</button>
      ${saved
        ? `<button type="button" class="small" data-action="del-idea" data-id="${esc(v.id)}">Tirar</button>`
        : `<button type="button" class="small" data-action="save-idea" data-id="${esc(v.videoId)}">Guardar</button>`}
    </div>
  </article>`;
}

async function loadIdeas() {
  savedIdeas = await api("/api/ideas");
  $("#saved-count").textContent = savedIdeas.length ? `(${savedIdeas.length})` : "";
  renderIdeas();
}
function renderIdeas() {
  $$(".switch button").forEach((b) => b.classList.toggle("on", b.dataset.ideas === ideasTab));
  const list = ideasTab === "saved" ? savedIdeas : huntItems;
  $("#hunt-results").innerHTML = list.length
    ? list.map((v) => ideaCard(v, ideasTab === "saved")).join("")
    : `<div class="empty" style="grid-column:1/-1">${ideasTab === "saved"
        ? "Nenhuma ideia guardada. Busque um assunto e clique em Guardar nas que gostar."
        : "<b>O número no canto mostra quantas vezes o vídeo passou da média do canal.</b><br />Quanto maior, mais o assunto chamou atenção."}</div>`;
  $("#hunt-more").innerHTML = ideasTab === "results" && state.hunt?.nextPageToken
    ? `<button type="button" data-action="more-ideas">Mostrar mais</button>` : "";
}
$$(".switch button").forEach((b) => b.addEventListener("click", () => { ideasTab = b.dataset.ideas; renderIdeas(); }));

$("#hunt-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const btn = $("button[type=submit]", e.target);
  const form = Object.fromEntries(new FormData(e.target));
  busy(btn, async () => {
    state.hunt = { ...form, nextPageToken: null };
    const r = await api("/api/hunt", { method: "POST", body: { ...form, days: +form.days } });
    huntItems = r.items;
    state.hunt.nextPageToken = r.nextPageToken;
    ideasTab = "results";
    renderIdeas();
    if (!r.items.length) toast("Nada encontrado nesse período. Tente um período maior em Mais filtros.");
  });
});
actions["more-ideas"] = (t) =>
  busy(t, async () => {
    const r = await api("/api/hunt", { method: "POST", body: { ...state.hunt, days: +state.hunt.days, pageToken: state.hunt.nextPageToken } });
    const seen = new Set(huntItems.map((x) => x.videoId));
    huntItems = [...huntItems, ...r.items.filter((x) => !seen.has(x.videoId))].sort((a, b) => b.multiplier - a.multiplier);
    state.hunt.nextPageToken = r.nextPageToken;
    renderIdeas();
  });
actions["save-idea"] = async (t) => {
  await api("/api/ideas", { method: "POST", body: huntItems.find((x) => x.videoId === t.dataset.id) });
  toast("Ideia guardada.");
  loadIdeas();
};
actions["del-idea"] = async (t) => {
  await api(`/api/ideas/${t.dataset.id}`, { method: "DELETE" });
  loadIdeas();
};
actions["use-idea"] = (t) => {
  const v = [...huntItems, ...savedIdeas].find((x) => x.videoId === t.dataset.id);
  state.reference = { title: v.title, channel: v.channel, description: v.description, url: v.url, thumbnail: v.thumbnail };
  location.hash = "#inicio";
};

// ---------- CANAIS ----------
function swatch(s, cls = "swatch") {
  const g = s.grade || {};
  const filter = `contrast(${g.contrast ?? 1}) saturate(${g.gray ? 0 : g.saturation ?? 1}) brightness(${1 + (g.brightness ?? 0)})`;
  const tint = s.tint?.color || "#3a2a7a";
  const word = s.sub?.upper ? "LEGENDA" : "Legenda";
  const box = s.sub?.box ? ` style="background:${esc(s.sub.boxColor || "#000")};padding:2px 6px;-webkit-text-stroke:0"` : "";
  return `<span class="${cls}" style="background:linear-gradient(135deg, ${esc(tint)}, #14072b 75%);filter:${filter};color:${esc(s.sub?.color || "#fff")}"><span${box}>${word}</span></span>`;
}

async function loadMolds() {
  [state.molds, state.styles, state.channels] = await Promise.all([api("/api/molds"), api("/api/styles"), api("/api/channels")]);
  $("#mold-list").innerHTML = state.molds.length
    ? state.molds
        .map((m) => {
          const st = state.styles.find((s) => s.id === m.styleId);
          const ch = state.channels.find((c) => c.id === m.channelId);
          return `<article class="card">
            <h3>${esc(m.name)}</h3>
            <p class="meta">${esc(m.niche || "Sem assunto definido")}</p>
            <div class="tags">
              <span class="tag hot">${esc(st?.name || "Turbo")}</span>
              <span class="tag">${m.format === "9:16" ? "Shorts" : "Vídeo normal"}</span>
              <span class="tag">${esc(m.minutes || 8)} min</span>
              ${ch ? `<span class="tag">YouTube: ${esc(ch.title)}</span>` : ""}
              ${m.autoUpload ? `<span class="tag hot">publica sozinho</span>` : ""}
            </div>
            <div class="foot">
              <button type="button" class="small" data-action="edit-mold" data-id="${esc(m.id)}">Editar</button>
              <button type="button" class="danger small" data-action="del-mold" data-id="${esc(m.id)}">Apagar</button>
            </div>
          </article>`;
        })
        .join("")
    : `<div class="empty" style="grid-column:1/-1"><b>Você ainda não tem canais.</b><br />Um canal guarda o assunto, a voz e o visual dos vídeos.<br />
        <button type="button" class="btn-primary" data-action="new-mold">Criar meu primeiro canal</button></div>`;

  $("#style-list").innerHTML = state.styles
    .map(
      (s) => `<article class="card style">
        ${swatch(s)}
        <div class="body">
          <h3>${esc(s.name)}</h3>
          <p>${esc(s.description || "")}</p>
          ${s.builtin ? "" : `<button type="button" class="danger small" data-action="del-style" data-id="${esc(s.id)}">Apagar</button>`}
        </div>
      </article>`,
    )
    .join("");
}

async function ensureVoices() {
  if (!state.voices.length) state.voices = await api("/api/voices").catch(() => []);
}

const LANGS = [
  ["pt-BR", "Português (Brasil)", "português do Brasil"],
  ["pt-PT", "Português (Portugal)", "português de Portugal"],
  ["es", "Espanhol", "espanhol"],
  ["en-US", "Inglês (EUA)", "inglês"],
];

async function openMold(m = {}) {
  if (!state.styles.length) state.styles = await api("/api/styles");
  if (!state.channels.length) state.channels = await api("/api/channels").catch(() => []);
  await ensureVoices();
  const voices = state.voices.length ? state.voices : [{ id: "pt-BR-AntonioNeural", locale: "pt-BR", gender: "Male" }];
  const lang = LANGS.find((l) => (m.voice || "pt-BR").startsWith(l[0])) || LANGS[0];
  const voiceOptions = (prefix, selected) =>
    voices
      .filter((v) => v.locale.startsWith(prefix))
      .map((v) => {
        const name = v.id.split("-").pop().replace("Neural", "").replace("Multilingual", " (multilíngue)");
        return `<option value="${esc(v.id)}" ${v.id === selected ? "selected" : ""}>${esc(name)}, voz ${v.gender === "Female" ? "feminina" : "masculina"}</option>`;
      })
      .join("");
  const f = $("#dlg-form");
  f.innerHTML = `
    <h2>${m.id ? "Editar canal" : "Novo canal"}</h2>
    <div class="grid-2">
      <label>Nome do canal <input name="name" required value="${esc(m.name)}" placeholder="Ex.: Mistérios do Mar" /></label>
      <label>Sobre o que são os vídeos? <input name="niche" value="${esc(m.niche)}" placeholder="Ex.: mistérios e casos reais" /></label>
    </div>
    <div class="grid-2">
      <div>
        <p class="hint">Formato</p>
        <div class="toggle" role="radiogroup">
          <label><input type="radio" name="format" value="16:9" ${m.format !== "9:16" ? "checked" : ""} /><span>Vídeo normal</span></label>
          <label><input type="radio" name="format" value="9:16" ${m.format === "9:16" ? "checked" : ""} /><span>Shorts</span></label>
        </div>
      </div>
      <label>Duração
        <select name="minutes">${[1, 3, 5, 8, 10, 15, 20].map((n) => `<option value="${n}" ${(m.minutes || 8) == n ? "selected" : ""}>${n} ${n === 1 ? "minuto" : "minutos"}</option>`).join("")}</select>
      </label>
    </div>
    <div class="grid-2">
      <label>Idioma
        <select name="lang" id="mold-lang">${LANGS.map((l) => `<option value="${l[0]}" ${l === lang ? "selected" : ""}>${l[1]}</option>`).join("")}</select>
      </label>
      <label>Voz do narrador <select name="voice" id="mold-voice">${voiceOptions(lang[0], m.voice || "pt-BR-AntonioNeural")}</select></label>
    </div>
    <div>
      <p class="hint">Visual da edição</p>
      <div class="style-pick">${state.styles
        .map((s) => `<label><input type="radio" name="styleId" value="${esc(s.id)}" ${(m.styleId || "turbo") === s.id ? "checked" : ""} />${swatch(s)}<small>${esc(s.name)}</small></label>`)
        .join("")}</div>
    </div>
    <details class="more">
      <summary>Mais opções</summary>
      <div class="stack">
        <div class="grid-2">
          <label>Jeito de falar <input name="tone" value="${esc(m.tone || "")}" placeholder="Ex.: misterioso e envolvente" /></label>
          <label>Para quem é <input name="audience" value="${esc(m.audience || "")}" placeholder="Ex.: adultos curiosos" /></label>
        </div>
        <div class="grid-2">
          <label>Velocidade da voz
            <select name="voiceRate">${[["-10%", "Mais devagar"], ["+0%", "Normal"], ["+5%", "Um pouco rápida"], ["+12%", "Rápida"]]
              .map(([v, t]) => `<option value="${v}" ${(m.voiceRate || "+5%") === v ? "selected" : ""}>${t}</option>`).join("")}</select>
          </label>
          <label>Cor do texto da capa <input name="thumbColor" type="color" value="${esc(m.thumbColor || "#FFE600")}" /></label>
        </div>
        <div class="grid-2">
          <label>Produto ou chamada no fim <input name="cta" value="${esc(m.cta || "")}" placeholder="Ex.: conheça meu e-book" /></label>
          <label>Link do produto <input name="productLink" value="${esc(m.productLink || "")}" placeholder="https://…" /></label>
        </div>
        <label>Pedidos para o roteiro <textarea name="instructions" rows="2" placeholder="Ex.: sempre terminar com uma pergunta para os comentários">${esc(m.instructions || "")}</textarea></label>
        <div class="grid-2">
          <label>Música de fundo (mp3)
            <input type="file" id="music-file" accept="audio/*" />
            <span class="hint" id="music-name">${m.music ? "Atual: " + esc(m.music.split(/[\\/]/).pop()) : "Nenhuma"}</span>
          </label>
          <label>Volume da música
            <select name="musicVolume">${[[0.06, "Baixinho"], [0.12, "Médio"], [0.2, "Alto"]].map(([v, t]) => `<option value="${v}" ${(m.musicVolume ?? 0.12) == v ? "selected" : ""}>${t}</option>`).join("")}</select>
          </label>
        </div>
        <div class="grid-2">
          <label>Canal do YouTube <select name="channelId"><option value="">Nenhum ainda</option>${state.channels
            .map((c) => `<option value="${esc(c.id)}" ${c.id === m.channelId ? "selected" : ""}>${esc(c.title)}</option>`).join("")}</select></label>
          <label>Quem pode ver <select name="privacy">${Object.entries(PRIVACY).map(([k, t]) => `<option value="${k}" ${(m.privacy || "private") === k ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        </div>
        <label class="check"><input type="checkbox" name="autoUpload" ${m.autoUpload ? "checked" : ""} /> Publicar sozinho quando o vídeo ficar pronto</label>
      </div>
    </details>
    <div class="actions end">
      <button value="cancel" formnovalidate class="ghost">Cancelar</button>
      <button value="ok" class="btn-primary">Salvar canal</button>
    </div>`;

  $("#mold-lang").addEventListener("change", (e) => {
    $("#mold-voice").innerHTML = voiceOptions(e.target.value, "");
  });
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
    const l = LANGS.find((x) => x[0] === data.lang) || LANGS[0];
    delete data.lang;
    data.language = l[2];
    data.autoUpload = !!data.autoUpload;
    data.minutes = +data.minutes;
    data.musicVolume = +data.musicVolume;
    data.music = music;
    if (m.id) data.id = m.id;
    try {
      await api("/api/molds", { method: "POST", body: data });
      toast("Canal salvo.");
      route();
    } catch (err) {
      toast(err.message, true);
    }
  };
}

$("#new-mold").addEventListener("click", () => openMold());
actions["new-mold"] = () => openMold();
actions["edit-mold"] = (t) => openMold(state.molds.find((m) => m.id === t.dataset.id));
actions["del-mold"] = async (t) => {
  if (!confirm("Apagar este canal? Os vídeos já feitos continuam.")) return;
  await api(`/api/molds/${t.dataset.id}`, { method: "DELETE" });
  loadMolds();
};
actions["del-style"] = async (t) => {
  if (!confirm("Apagar este visual?")) return;
  await api(`/api/styles/${t.dataset.id}`, { method: "DELETE" });
  loadMolds();
};

$("#learn-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  const hint = prompt("Quer contar algo sobre esse visual? (pode deixar em branco)") || "";
  toast("Analisando o vídeo. Leva mais ou menos 1 minuto.");
  try {
    const s = await api("/api/styles/learn", {
      method: "POST",
      body: file,
      headers: { "x-filename": encodeURIComponent(file.name), "x-hint": encodeURIComponent(hint) },
    });
    toast(`Visual criado: ${s.name}`);
    loadMolds();
  } catch (err) {
    toast(err.message, true);
  }
});

// ---------- PUBLICAR ----------
async function loadUploads() {
  [state.molds, state.channels] = await Promise.all([api("/api/molds"), api("/api/channels")]);
  const list = (await api("/api/videos")).filter((v) => v.status === "done");
  if (!list.length) {
    $("#upload-list").innerHTML = `<div class="empty"><b>Nenhum vídeo pronto ainda.</b><br />Os vídeos aparecem aqui quando terminam.<br /><a class="btn-primary" href="#inicio">Fazer um vídeo</a></div>`;
    return;
  }
  const noChannel = !state.channels.length;
  $("#upload-list").innerHTML =
    (noChannel
      ? `<div class="notice">Para publicar, conecte seu canal do YouTube. <a href="/api/auth/youtube">Conectar agora</a> (precisa das chaves do YouTube em <a href="#ajustes">Ajustes</a>).</div>`
      : "") +
    list
      .map((v) => {
        const mold = state.molds.find((m) => m.id === v.moldId);
        const up = v.upload || {};
        const st =
          up.status === "uploaded"
            ? `<p class="status ok">Publicado: <a href="${esc(up.url)}" target="_blank" rel="noopener">${esc(up.url)}</a></p>${up.thumbError ? `<p class="err">A capa não foi aceita pelo YouTube: ${esc(up.thumbError)}</p>` : ""}`
            : up.status === "uploading"
              ? `<p class="status run">Enviando…</p>`
              : up.status === "error"
                ? `<p class="status bad">Não deu certo: ${esc(up.error)}</p>`
                : `<p class="status run">Pronto para publicar</p>`;
        return `<article class="pub">
          <div>
            <video src="/media/${esc(v.id)}/final.mp4" controls preload="metadata"></video>
            <img class="th" src="/media/${esc(v.id)}/thumb.jpg?${v.updatedAt}" alt="Capa" />
            <div class="actions" style="margin-top:12px">
              <a class="btn-secondary small" href="/media/${esc(v.id)}/final.mp4" download>Baixar vídeo</a>
              <a class="btn-secondary small" href="/media/${esc(v.id)}/thumb.jpg" download>Baixar capa</a>
            </div>
          </div>
          <form data-id="${esc(v.id)}">
            ${st}
            <label>Título <input name="title" maxlength="100" value="${esc(v.seo.title)}" /></label>
            <label>Descrição <textarea name="description" rows="7">${esc(v.seo.description)}</textarea></label>
            <label>Tags <span class="hint">separadas por vírgula</span><input name="tags" value="${esc((v.seo.tags || []).join(", "))}" /></label>
            <div class="grid-3">
              <label>Canal <select name="channelId">${noChannel
                ? `<option value="">Nenhum conectado</option>`
                : state.channels.map((c) => `<option value="${esc(c.id)}" ${c.id === (up.channelId || mold?.channelId) ? "selected" : ""}>${esc(c.title)}</option>`).join("")}</select></label>
              <label>Quem pode ver <select name="privacy">${Object.entries(PRIVACY).map(([k, t]) => `<option value="${k}" ${(mold?.privacy || "private") === k ? "selected" : ""}>${t}</option>`).join("")}</select></label>
              <label>Agendar <span class="hint">opcional</span><input type="datetime-local" name="publishAt" /></label>
            </div>
            <div class="actions end">
              <button type="button" data-action="save-seo" data-id="${esc(v.id)}">Salvar textos</button>
              <button type="button" class="btn-primary btn-big" data-action="upload" data-id="${esc(v.id)}" ${up.status === "uploading" || noChannel ? "disabled" : ""}>Publicar no YouTube</button>
            </div>
          </form>
        </article>`;
      })
      .join("");
}

function seoFrom(form) {
  return {
    title: form.title.value,
    description: form.description.value,
    tags: form.tags.value.split(",").map((t) => t.trim()).filter(Boolean),
  };
}
actions["save-seo"] = async (t) => {
  await busy(t, () => api(`/api/videos/${t.dataset.id}/seo`, { method: "PUT", body: seoFrom(t.closest("form")) }));
  toast("Textos salvos.");
};
actions.upload = async (t) => {
  const form = t.closest("form");
  await busy(t, async () => {
    await api(`/api/videos/${t.dataset.id}/seo`, { method: "PUT", body: seoFrom(form) });
    toast("Publicando no YouTube…");
    await api(`/api/videos/${t.dataset.id}/upload`, {
      method: "POST",
      body: {
        channelId: form.channelId.value,
        privacy: form.privacy.value,
        publishAt: form.publishAt.value ? new Date(form.publishAt.value).toISOString() : undefined,
      },
    });
    toast("Publicado no YouTube.");
  });
  loadUploads();
};

// ---------- RESULTADOS ----------
function sparkline(rows, key) {
  if (!rows.length) return "";
  const vals = rows.map((r) => +r[key] || 0);
  const max = Math.max(...vals, 1);
  const w = 600, h = 120;
  const pts = vals.map((v, i) => `${(i / Math.max(vals.length - 1, 1)) * w},${h - (v / max) * (h - 12) - 6}`).join(" ");
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Views por dia">
    <polyline points="0,${h} ${pts} ${w},${h}" fill="rgba(255,230,0,.15)" stroke="none" />
    <polyline points="${pts}" fill="none" stroke="#ffe600" stroke-width="3" vector-effect="non-scaling-stroke" />
  </svg>`;
}

async function loadDashboard(refresh = false) {
  const days = $("#dash-days").value;
  $("#dash").innerHTML = `<div class="empty">Carregando os números…</div>`;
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
    ? `<div class="kpi"><b>${num(sum("views"))}</b><span>views no período</span></div>
       <div class="kpi"><b>${num(data.reduce((a, c) => a + (c.subscribers || 0), 0))}</b><span>inscritos somando os canais</span></div>
       <div class="kpi"><b>${money(sum("estimatedRevenue"))}</b><span>AdSense estimado</span></div>
       <div class="kpi"><b>${money(manual("sales") + manual("partnerships"), "BRL")}</b><span>vendas e parcerias</span></div>`
    : "";
  $("#dash").innerHTML = data.length
    ? data
        .map(
          (c) => `<article class="chan">
      <header>
        ${c.thumbnail ? `<img src="${esc(c.thumbnail)}" alt="" />` : ""}
        <div class="grow"><h3>${esc(c.title)}</h3><p class="hint">${c.produced || 0} vídeos publicados pelo app</p></div>
        <button type="button" class="danger small" data-action="del-chan" data-id="${esc(c.id)}">Desconectar</button>
      </header>
      <div class="kpis">
        <div class="kpi"><b>${num(c.subscribers)}</b><span>inscritos</span></div>
        <div class="kpi"><b>${num(c.period?.views)}</b><span>views no período</span></div>
        <div class="kpi"><b>${num(Math.round((c.period?.estimatedMinutesWatched || 0) / 60))}h</b><span>horas assistidas</span></div>
        <div class="kpi"><b>${c.period?.estimatedRevenue != null ? money(c.period.estimatedRevenue) : "—"}</b><span>AdSense</span></div>
      </div>
      <div class="chart">${sparkline(c.daily || [], "views")}</div>
      <form class="manual" data-manual="${esc(c.id)}">
        <label>Vendas (R$) <input name="sales" type="number" step="0.01" value="${esc(c.manual?.sales || 0)}" /></label>
        <label>Parcerias (R$) <input name="partnerships" type="number" step="0.01" value="${esc(c.manual?.partnerships || 0)}" /></label>
        <button type="submit">Salvar valores</button>
      </form>
      ${(c.errors || []).map((e) => `<p class="err">${esc(e)}</p>`).join("")}
    </article>`,
        )
        .join("")
    : `<div class="empty"><b>Nenhum canal do YouTube conectado.</b><br />Clique em Conectar canal do YouTube. Antes, coloque as chaves do YouTube em <a href="#ajustes">Ajustes</a>.</div>`;
}
$("#dash-refresh").addEventListener("click", () => loadDashboard(true));
$("#dash-days").addEventListener("change", () => loadDashboard());
document.addEventListener("submit", async (e) => {
  const id = e.target.dataset.manual;
  if (!id) return;
  e.preventDefault();
  await api(`/api/channels/${id}/manual`, { method: "PUT", body: { sales: +e.target.sales.value, partnerships: +e.target.partnerships.value } });
  toast("Valores salvos.");
  loadDashboard();
});
actions["del-chan"] = async (t) => {
  if (!confirm("Desconectar este canal do app? Nada muda no YouTube.")) return;
  await api(`/api/channels/${t.dataset.id}`, { method: "DELETE" });
  loadDashboard();
};

// ---------- AJUSTES ----------
let settingsCache = {};
async function loadSettings() {
  const [s, status] = await Promise.all([api("/api/settings"), api("/api/status")]);
  settingsCache = s;
  const f = $("#settings-form");
  for (const el of f.elements) {
    if (!el.name) continue;
    if (el.type === "radio") el.checked = el.value === status.brain;
    else el.value = s[el.name] || "";
  }
  $("#redirect-uri").textContent = s.redirectUri;
  showBrain();
}

function showBrain() {
  const brain = $("#settings-form").aiProvider.value;
  $("#brain-claude").hidden = brain !== "claude";
  $("#brain-opencode").hidden = brain !== "opencode";
  if (brain === "opencode") loadOpenCode();
}
$$("#settings-form input[name=aiProvider]").forEach((r) => r.addEventListener("change", showBrain));

async function loadOpenCode() {
  const box = $("#brain-opencode");
  box.innerHTML = `<p class="hint">Procurando o OpenCode neste computador…</p>`;
  const oc = await api("/api/opencode").catch((e) => ({ installed: false, error: e.message }));
  if (!oc.installed) {
    box.innerHTML = `<div class="notice bad"><b>OpenCode não encontrado.</b> Instale grátis em <a href="https://opencode.ai" target="_blank" rel="noopener">opencode.ai</a>, abra uma vez para entrar, e depois clique em Procurar de novo.</div>
      <div><button type="button" class="small" data-action="recheck-opencode">Procurar de novo</button></div>`;
    return;
  }
  const current = settingsCache.opencodeModel || "";
  const free = oc.models.filter((m) => m.free);
  const paid = oc.models.filter((m) => !m.free);
  box.innerHTML = `<div class="notice ok">OpenCode encontrado.</div>
    <label>Modelo
      <select name="opencodeModel">
        <option value="">O que estiver como padrão no OpenCode</option>
        ${free.length ? `<optgroup label="Grátis">${free.map((m) => `<option value="${esc(m.id)}" ${m.id === current ? "selected" : ""}>${esc(m.id.replace("opencode/", ""))}</option>`).join("")}</optgroup>` : ""}
        ${paid.length ? `<optgroup label="Outros (podem cobrar)">${paid.map((m) => `<option value="${esc(m.id)}" ${m.id === current ? "selected" : ""}>${esc(m.id)}</option>`).join("")}</optgroup>` : ""}
      </select>
    </label>
    <p class="hint">Os modelos grátis do OpenCode mudam de tempos em tempos. Se um parar de funcionar, escolha outro da lista.</p>
    ${oc.error ? `<p class="err">${esc(oc.error)}</p>` : ""}`;
}
actions["recheck-opencode"] = () => loadOpenCode();

$("#settings-form").addEventListener("submit", (e) => {
  e.preventDefault();
  busy($("button[type=submit]", e.target), async () => {
    await api("/api/settings", { method: "POST", body: Object.fromEntries(new FormData(e.target)) });
    toast("Ajustes salvos.");
    loadSettings();
  });
});

// ---------- sair ----------
$("#quit").addEventListener("click", async () => {
  if (!confirm("Fechar o Faro Studio? Vídeos sendo feitos param e continuam quando você abrir de novo.")) return;
  await api("/api/quit", { method: "POST" }).catch(() => {});
  document.body.innerHTML = `<main><div class="empty"><b>O Faro Studio foi fechado.</b><br />Pode fechar esta janela.</div></main>`;
});

const loaders = {
  inicio: loadHome,
  ideias: loadIdeas,
  canais: loadMolds,
  publicar: loadUploads,
  resultados: () => loadDashboard(),
  ajustes: loadSettings,
};
route();
