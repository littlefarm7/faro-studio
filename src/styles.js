// Estilos de edição paramétricos. Cada estilo é só um conjunto de parâmetros
// que o editor (media.js) transforma em filtros do FFmpeg. Estilos "aprendidos"
// a partir de um vídeo de referência usam exatamente o mesmo formato.
import { styles as customStyles } from "./store.js";

const sub = (o) => ({
  color: "#FFFFFF",
  outline: 4,
  size: 0.055, // fração da altura do vídeo
  position: "bottom", // bottom | center
  upper: false,
  box: false,
  boxColor: "#000000",
  words: 6, // palavras por legenda
  ...o,
});

const base = {
  media: "photo", // photo | video
  cut: 5, // segundos por visual
  motion: "alternate", // zoomin | zoomout | pan | alternate | none
  grade: { contrast: 1, saturation: 1, brightness: 0, gamma: 1, gray: false, hue: 0 },
  grain: 0,
  vignette: false,
  blurBg: false,
  tint: null, // { color: "#RRGGBB", opacity: 0.15 }
  letterbox: false,
  fade: 0.25,
};

const preset = (id, name, description, o) => ({
  id,
  name,
  description,
  builtin: true,
  ...base,
  ...o,
  grade: { ...base.grade, ...(o.grade || {}) },
  sub: sub(o.sub),
});

export const BUILTIN_STYLES = [
  preset("turbo", "Turbo", "Cortes rápidos, zoom alternado, legenda amarela no centro.", {
    cut: 2.5,
    grade: { contrast: 1.1, saturation: 1.25 },
    sub: { color: "#FFE600", position: "center", upper: true, words: 3, size: 0.075, outline: 6 },
  }),
  preset("documentario", "Documentário", "Zoom lento, vinheta, legenda com caixa.", {
    cut: 6,
    motion: "zoomin",
    vignette: true,
    sub: { box: true, size: 0.045 },
  }),
  preset("noir", "Noir", "Preto e branco, granulado e contraste alto.", {
    cut: 5,
    grade: { contrast: 1.3, gray: true },
    grain: 25,
    vignette: true,
  }),
  preset("vhs", "Retrô VHS", "Cores saturadas, ruído e tom quente de fita.", {
    cut: 4,
    motion: "pan",
    grade: { saturation: 1.4, contrast: 1.05 },
    grain: 30,
    tint: { color: "#FF8A00", opacity: 0.12 },
    sub: { color: "#FFE600", upper: true },
  }),
  preset("minimal", "Minimal", "Imagem inteira sobre fundo desfocado, sem movimento.", {
    cut: 6,
    motion: "none",
    blurBg: true,
    sub: { position: "center", size: 0.05 },
  }),
  preset("cinema", "Cinema", "Faixas pretas, cor contida, legenda discreta.", {
    cut: 5,
    motion: "zoomout",
    letterbox: true,
    grade: { contrast: 1.15, saturation: 0.9 },
    sub: { size: 0.04, outline: 3 },
  }),
  preset("neon", "Neon", "Saturação alta com tom magenta e legenda ciano.", {
    cut: 3,
    grade: { contrast: 1.25, saturation: 1.6 },
    tint: { color: "#FF00C8", opacity: 0.1 },
    sub: { color: "#00F0FF", position: "center", upper: true, words: 4, size: 0.065 },
  }),
  preset("pastel", "Pastel", "Claro e suave, legenda em caixa rosa.", {
    cut: 5,
    grade: { brightness: 0.05, saturation: 0.8, contrast: 0.92 },
    sub: { box: true, boxColor: "#FF7AA2" },
  }),
  preset("misterio", "Mistério", "Escuro, frio e granulado. Bom para true crime.", {
    cut: 5,
    motion: "zoomin",
    grade: { brightness: -0.08, saturation: 0.6, contrast: 1.15 },
    tint: { color: "#1E3A8A", opacity: 0.18 },
    grain: 12,
    vignette: true,
  }),
  preset("sepia", "Sépia antigo", "Visual de foto antiga, ótimo para história.", {
    cut: 6,
    motion: "pan",
    grade: { gray: true, contrast: 1.1 },
    tint: { color: "#704214", opacity: 0.35 },
    grain: 20,
    vignette: true,
    sub: { color: "#F5E6C8" },
  }),
  preset("stock", "Clipes de vídeo", "Usa vídeos de banco em vez de fotos.", {
    media: "video",
    cut: 4,
    motion: "none",
    sub: { box: true },
  }),
  preset("shorts", "Shorts viral", "Clipes curtos, legenda gigante de 2 palavras.", {
    media: "video",
    cut: 2,
    motion: "none",
    grade: { saturation: 1.2, contrast: 1.1 },
    sub: { color: "#FFE600", position: "center", upper: true, words: 2, size: 0.07, outline: 7 },
  }),
];

export function allStyles() {
  return [...BUILTIN_STYLES, ...customStyles.all()];
}

export function getStyle(id) {
  return allStyles().find((s) => s.id === id) || BUILTIN_STYLES[0];
}

// Normaliza um estilo vindo da IA ou do usuário para o formato completo.
export function normalizeStyle(raw) {
  return {
    ...base,
    ...raw,
    builtin: false,
    grade: { ...base.grade, ...(raw.grade || {}) },
    sub: sub(raw.sub),
  };
}
