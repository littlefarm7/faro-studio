// YouTube: caçada de ideias (chave de API), conexão de canais (OAuth),
// upload de vídeos e métricas do painel.
import fs from "node:fs";
import { google } from "googleapis";
import { settings, channels } from "./store.js";

export const REDIRECT_PATH = "/oauth/callback";
const SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
  "https://www.googleapis.com/auth/yt-analytics-monetary.readonly",
];

function apiKeyClient() {
  const key = settings.get().youtubeKey;
  if (!key) throw new Error("Defina a chave da YouTube Data API em Configurações.");
  return google.youtube({ version: "v3", auth: key });
}

// ---------- Caçada de ideias ----------
const PERIODS = { 7: 7, 30: 30, 90: 90, 365: 365 };

export async function hunt({ niche, days = 30, region, language, duration = "any", pageToken }) {
  const yt = apiKeyClient();
  const after = new Date(Date.now() - (PERIODS[days] || 30) * 864e5).toISOString();
  const search = await yt.search.list({
    part: ["snippet"],
    q: niche,
    type: ["video"],
    order: "viewCount",
    publishedAfter: after,
    maxResults: 50,
    regionCode: region || undefined,
    relevanceLanguage: language || undefined,
    videoDuration: duration,
    pageToken: pageToken || undefined,
  });
  const ids = search.data.items.map((i) => i.id.videoId).filter(Boolean);
  if (!ids.length) return { items: [], nextPageToken: null };

  const vids = await yt.videos.list({ part: ["snippet", "statistics", "contentDetails"], id: ids, maxResults: 50 });
  const channelIds = [...new Set(vids.data.items.map((v) => v.snippet.channelId))];
  const chans = new Map();
  for (let i = 0; i < channelIds.length; i += 50) {
    const r = await yt.channels.list({ part: ["statistics", "snippet"], id: channelIds.slice(i, i + 50), maxResults: 50 });
    for (const c of r.data.items) chans.set(c.id, c);
  }

  const items = vids.data.items.map((v) => {
    const c = chans.get(v.snippet.channelId);
    const views = +v.statistics.viewCount || 0;
    const subs = +(c?.statistics.subscriberCount || 0);
    const chViews = +(c?.statistics.viewCount || 0);
    const chVideos = +(c?.statistics.videoCount || 1);
    const avg = chViews / Math.max(chVideos, 1);
    const ageDays = Math.max(1, (Date.now() - new Date(v.snippet.publishedAt)) / 864e5);
    return {
      videoId: v.id,
      title: v.snippet.title,
      description: v.snippet.description,
      channel: v.snippet.channelTitle,
      channelId: v.snippet.channelId,
      thumbnail: v.snippet.thumbnails?.high?.url || v.snippet.thumbnails?.default?.url,
      publishedAt: v.snippet.publishedAt,
      duration: v.contentDetails.duration,
      views,
      likes: +v.statistics.likeCount || 0,
      comments: +v.statistics.commentCount || 0,
      subs,
      channelAvg: Math.round(avg),
      // quantas vezes acima da média do próprio canal
      multiplier: avg > 0 ? +(views / avg).toFixed(1) : 0,
      viewsPerSub: subs > 0 ? +(views / subs).toFixed(2) : null,
      viewsPerDay: Math.round(views / ageDays),
      url: `https://www.youtube.com/watch?v=${v.id}`,
    };
  });
  items.sort((a, b) => b.multiplier - a.multiplier);
  return { items, nextPageToken: search.data.nextPageToken || null };
}

// ---------- OAuth ----------
function oauth(baseUrl) {
  const s = settings.get();
  if (!s.googleClientId || !s.googleClientSecret)
    throw new Error("Defina o Client ID e o Client Secret do Google em Configurações.");
  return new google.auth.OAuth2(s.googleClientId, s.googleClientSecret, baseUrl + REDIRECT_PATH);
}

export function authUrl(baseUrl) {
  return oauth(baseUrl).generateAuthUrl({
    access_type: "offline",
    prompt: "consent select_account",
    scope: SCOPES,
    include_granted_scopes: true,
  });
}

export async function finishAuth(baseUrl, code) {
  const client = oauth(baseUrl);
  const { tokens } = await client.getToken(code);
  client.setCredentials(tokens);
  const yt = google.youtube({ version: "v3", auth: client });
  const me = await yt.channels.list({ part: ["snippet", "statistics"], mine: true });
  const ch = me.data.items?.[0];
  if (!ch) throw new Error("Essa conta Google não tem canal no YouTube.");
  const previous = channels.get(ch.id);
  channels.upsert({
    id: ch.id,
    title: ch.snippet.title,
    thumbnail: ch.snippet.thumbnails?.default?.url,
    baseUrl,
    tokens: { ...(previous?.tokens || {}), ...tokens },
    manual: previous?.manual || { sales: 0, partnerships: 0 },
  });
  return ch.snippet.title;
}

function authedClient(channelId) {
  const ch = channels.get(channelId);
  if (!ch) throw new Error("Canal não conectado.");
  const client = oauth(ch.baseUrl);
  client.setCredentials(ch.tokens);
  client.on("tokens", (t) => channels.upsert({ id: ch.id, tokens: { ...channels.get(ch.id).tokens, ...t } }));
  return client;
}

// ---------- Upload ----------
export async function upload({ channelId, file, thumb, title, description, tags, privacy = "private", publishAt }) {
  const auth = authedClient(channelId);
  const yt = google.youtube({ version: "v3", auth });
  const status = { privacyStatus: publishAt ? "private" : privacy, selfDeclaredMadeForKids: false };
  if (publishAt) status.publishAt = new Date(publishAt).toISOString();
  const res = await yt.videos.insert({
    part: ["snippet", "status"],
    requestBody: {
      snippet: { title: title.slice(0, 100), description: description.slice(0, 4900), tags, categoryId: "22" },
      status,
    },
    media: { body: fs.createReadStream(file) },
  });
  const videoId = res.data.id;
  let thumbError = null;
  if (thumb && fs.existsSync(thumb)) {
    try {
      await yt.thumbnails.set({ videoId, media: { mimeType: "image/jpeg", body: fs.createReadStream(thumb) } });
    } catch (err) {
      // canais não verificados não podem enviar thumbnail personalizada
      thumbError = err.message;
    }
  }
  return { videoId, url: `https://youtu.be/${videoId}`, thumbError };
}

// ---------- Painel ----------
const day = (d) => d.toISOString().slice(0, 10);

export async function channelStats(channelId, days = 28) {
  const auth = authedClient(channelId);
  const yt = google.youtube({ version: "v3", auth });
  const me = await yt.channels.list({ part: ["snippet", "statistics"], mine: true });
  const ch = me.data.items[0];
  const out = {
    id: ch.id,
    title: ch.snippet.title,
    thumbnail: ch.snippet.thumbnails?.default?.url,
    subscribers: +ch.statistics.subscriberCount || 0,
    totalViews: +ch.statistics.viewCount || 0,
    videos: +ch.statistics.videoCount || 0,
    daily: [],
    period: {},
    errors: [],
  };
  const analytics = google.youtubeAnalytics({ version: "v2", auth });
  const end = new Date();
  const start = new Date(Date.now() - days * 864e5);
  const query = async (metrics) =>
    analytics.reports.query({
      ids: "channel==MINE",
      startDate: day(start),
      endDate: day(end),
      metrics,
      dimensions: "day",
      sort: "day",
    });
  let rows;
  try {
    rows = (await query("views,estimatedMinutesWatched,subscribersGained,subscribersLost,estimatedRevenue")).data;
  } catch (err) {
    out.errors.push("Receita indisponível (canal sem monetização ou sem permissão): " + err.message);
    try {
      rows = (await query("views,estimatedMinutesWatched,subscribersGained,subscribersLost")).data;
    } catch (err2) {
      out.errors.push("Analytics indisponível: " + err2.message);
    }
  }
  if (rows) {
    const cols = rows.columnHeaders.map((c) => c.name);
    out.daily = (rows.rows || []).map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
    for (const c of cols.slice(1)) out.period[c] = out.daily.reduce((a, d) => a + (+d[c] || 0), 0);
  }
  return out;
}
