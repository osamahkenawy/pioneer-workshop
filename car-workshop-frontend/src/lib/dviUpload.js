/**
 * dviUpload.js — photos and video for the digital inspection, on poor
 * workshop Wi-Fi (WS2 2A.4.3).
 *
 * Each file is queued in IndexedDB first, so a dropped connection, a closed
 * tab or a reload loses nothing. The queue then sends it in 1 MB chunks
 * (routes/dvi.js POST /:id/uploads, PUT /:id/uploads/:clientId?offset=);
 * after a failure it asks the server how far it got and carries on from
 * there. Photos are shrunk on the tablet (longest side 1920 px, JPEG) before
 * they are queued; every file gets a small thumbnail (a video's from its first
 * second). Videos are sent as recorded: keep clips short.
 */
import { getToken } from './api';

const API_URL = import.meta.env.VITE_API_URL || '/api';
const DB = 'pioneer-dvi';
const STORE = 'uploads';
const CHUNK = 1024 * 1024;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'client_id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function tx(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(out?.result ?? out);
    t.onerror = () => reject(t.error);
  });
}
const put = item => tx('readwrite', s => s.put(item));
const remove = id => tx('readwrite', s => s.delete(id));
const all = () => tx('readonly', s => s.getAll());

const newId = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : `${Date.now()}${Math.random().toString(36).slice(2)}`);

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = URL.createObjectURL(blob);
  });
}
function draw(source, w, h, max, quality) {
  const scale = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale); c.height = Math.round(h * scale);
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  return { canvas: c, toBlob: () => new Promise(r => c.toBlob(r, 'image/jpeg', quality)), dataUrl: () => c.toDataURL('image/jpeg', 0.7) };
}

/** A photo: shrunk to 1920 px JPEG when it is larger, and a 320 px thumbnail. */
async function preparePhoto(file) {
  const img = await loadImage(file);
  let blob = file;
  if (Math.max(img.naturalWidth, img.naturalHeight) > 1920 || file.size > 1.5 * 1024 * 1024) {
    blob = (await draw(img, img.naturalWidth, img.naturalHeight, 1920, 0.82).toBlob()) || file;
  }
  const thumb = draw(img, img.naturalWidth, img.naturalHeight, 320, 0.7).dataUrl();
  URL.revokeObjectURL(img.src);
  return { blob, mime: blob.type || 'image/jpeg', thumb };
}

/** A video: as recorded, with a thumbnail from its first second (none if the browser cannot decode it). */
function prepareVideo(file) {
  return new Promise(resolve => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    const done = thumb => { URL.revokeObjectURL(url); resolve({ blob: file, mime: file.type || 'video/mp4', thumb }); };
    const timer = setTimeout(() => done(null), 5000);
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    v.onloadeddata = () => { v.currentTime = Math.min(1, (v.duration || 2) / 2); };
    v.onseeked = () => { clearTimeout(timer); try { done(draw(v, v.videoWidth, v.videoHeight, 320, 0.7).dataUrl()); } catch { done(null); } };
    v.onerror = () => { clearTimeout(timer); done(null); };
    v.src = url;
  });
}

const listeners = new Set();
/** Called with the queue (for the inspection screen) whenever it changes, and with each finished upload. */
export function onQueueChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
async function emit(extra) {
  const items = (await all()).map(({ blob, ...rest }) => rest); // eslint-disable-line no-unused-vars
  listeners.forEach(fn => fn(items, extra));
}

/** Queue a photo or video for an inspection line. Returns the queued item. */
export async function enqueue({ inspectionId, resultId, file }) {
  const kind = file.type.startsWith('video/') ? 'video' : 'photo';
  const prepared = kind === 'photo' ? await preparePhoto(file) : await prepareVideo(file);
  const item = {
    client_id: newId(), inspection_id: inspectionId, result_id: resultId, kind,
    mime: prepared.mime, size: prepared.blob.size, blob: prepared.blob, thumb: prepared.thumb,
    sent: 0, state: 'queued', error: null, queued_at: Date.now(),
  };
  await put(item);
  await emit();
  run();
  return item;
}

/** Drop a queued file (one the server refused, or the inspector changed their mind). */
export async function discard(clientId) { await remove(clientId); await emit(); }

/** What is waiting, without the file bytes. */
export async function queued(inspectionId) {
  return (await all()).filter(i => i.inspection_id === inspectionId).map(({ blob, ...rest }) => rest); // eslint-disable-line no-unused-vars
}

async function call(method, path, body, isRaw = false) {
  const headers = { Authorization: `Bearer ${getToken()}` };
  if (!isRaw) headers['Content-Type'] = 'application/json';
  else headers['Content-Type'] = 'application/octet-stream';
  const res = await fetch(`${API_URL}${path}`, { method, headers, credentials: 'include', body: isRaw ? body : JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function send(item) {
  const base = `/dvi/${item.inspection_id}/uploads`;
  let r = await call('POST', base, { client_id: item.client_id, result_id: item.result_id, kind: item.kind, mime: item.mime, size: item.size, thumb: item.thumb });
  if (r.status >= 400 && r.status < 500) return { refused: r.json.message || 'The server refused this file.' };
  if (!r.json.success) throw new Error(r.json.message || 'Upload failed');
  if (r.json.done) return { media: r.json.media };
  let offset = r.json.received || 0;
  while (offset < item.size) {
    const chunk = item.blob.slice(offset, offset + CHUNK);
    r = await call('PUT', `${base}/${item.client_id}?offset=${offset}`, chunk, true);
    if (r.status === 409 && r.json.code === 'OFFSET') { offset = r.json.received; continue; }
    if (r.status >= 400 && r.status < 500) return { refused: r.json.message || 'The server refused this file.' };
    if (!r.json.success) throw new Error(r.json.message || 'Upload failed');
    if (r.json.done) return { media: r.json.media };
    offset = r.json.received;
    await put({ ...item, sent: offset, state: 'sending' });
    await emit();
  }
  throw new Error('Upload incomplete');
}

let running = false;
/** Send everything queued, one file at a time; on a network error wait and try again. */
export async function run() {
  if (running) return;
  running = true;
  try {
    let backoff = 2000;
    for (;;) {
      const next = (await all()).filter(i => i.state !== 'refused').sort((a, b) => a.queued_at - b.queued_at)[0];
      if (!next) break;
      if (!navigator.onLine) { await emit(); break; }
      try {
        await put({ ...next, state: 'sending', error: null });
        await emit();
        const out = await send(next);
        if (out.refused) {
          await put({ ...next, state: 'refused', error: out.refused });
          await emit();
        } else {
          await remove(next.client_id);
          await emit({ done: { client_id: next.client_id, inspection_id: next.inspection_id, media: out.media } });
        }
        backoff = 2000;
      } catch (err) {
        await put({ ...next, state: 'waiting', error: err.message || 'No connection' });
        await emit();
        await new Promise(r => setTimeout(r, backoff));
        backoff = Math.min(backoff * 2, 60000);
      }
    }
  } finally { running = false; }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => run());
}
