// Persistência simples em arquivos JSON dentro de data/.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..");
export const DATA_DIR = path.join(ROOT, "data");
export const OUTPUT_DIR = path.join(DATA_DIR, "output");
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

const cache = new Map();

function file(name) {
  return path.join(DATA_DIR, `${name}.json`);
}

export function load(name, fallback) {
  if (cache.has(name)) return cache.get(name);
  let value = fallback;
  try {
    value = JSON.parse(fs.readFileSync(file(name), "utf8").replace(/^﻿/, ""));
  } catch {
    /* arquivo ainda não existe */
  }
  cache.set(name, value);
  return value;
}

export function save(name, value) {
  cache.set(name, value);
  const tmp = file(name) + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file(name));
}

export const newId = () => crypto.randomBytes(6).toString("hex");

// Coleções (listas de objetos com id)
export const collection = (name) => ({
  all: () => load(name, []),
  get: (id) => load(name, []).find((x) => x.id === id),
  upsert(item) {
    const list = load(name, []);
    if (!item.id) item.id = newId();
    const i = list.findIndex((x) => x.id === item.id);
    if (i >= 0) list[i] = { ...list[i], ...item };
    else list.unshift(item);
    save(name, list);
    return list.find((x) => x.id === item.id);
  },
  remove(id) {
    save(name, load(name, []).filter((x) => x.id !== id));
  },
});

export const settings = {
  get: () => load("settings", {}),
  set(patch) {
    const next = { ...load("settings", {}), ...patch };
    save("settings", next);
    return next;
  },
};

export const molds = collection("molds");
export const ideas = collection("ideas");
export const videos = collection("videos");
export const channels = collection("channels");
export const styles = collection("styles");
