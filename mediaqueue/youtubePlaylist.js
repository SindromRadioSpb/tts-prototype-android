'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const crypto = require('node:crypto');
const { MediaQueueError, LIMITS } = require('./mediaQueueRepo');

const fail = (code, status = 400) => { throw new MediaQueueError('MEDIA_PLAYLIST_' + code, status); };
function playlistId(text) {
  let url;
  try { url = new URL(String(text)); } catch { return null; }
  const ids = url.searchParams.getAll('list');
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
      !['www.youtube.com', 'youtube.com', 'music.youtube.com', 'm.youtube.com', 'youtu.be'].includes(url.hostname) ||
      !(url.hostname === 'youtu.be' ? /^\/[\w-]{11}$/.test(url.pathname) : ['/playlist', '/watch'].includes(url.pathname)) ||
      ids.length !== 1 || !/^(PL|UU|OLAK5uy_)[\w-]{8,80}$/.test(ids[0])) return null;
  return ids[0];
}

async function readCatalog(id) {
  const { stdout } = await promisify(execFile)(process.platform === 'win32' ? 'python.exe' : 'python3',
    ['-I', '-B', path.join(__dirname, 'playlist_catalog.py'), id],
    { timeout: 70000, windowsHide: true, maxBuffer: 12 * 1024 * 1024 });
  return JSON.parse(stdout);
}

// Bound the number of lookups, memory and lifetime. Never accept client-supplied titles or durations.
function createPlaylistPreview(queue, load = readCatalog, now = Date.now) {
  const snapshots = new Map();
  let running = false;
  const expire = () => {
    for (const [key, value] of snapshots) if (value.until <= now()) snapshots.delete(key);
  };
  async function preview(owner, url) {
    const id = playlistId(url);
    if (!id) fail('INVALID');
    if (running) fail('BUSY', 429);
    running = true;
    let data;
    try {
      data = await load(id);
      if (data.playlist_id !== id || !data.items.length || data.items.length > 2000) fail('FAILED', 502);
    } catch (e) { fail(e.code === 2 ? 'LIMIT' : 'FAILED', 502); }
    finally { running = false; }
    expire();
    if (snapshots.size >= 8) snapshots.delete(snapshots.keys().next().value);
    const token = crypto.randomUUID();
    const { existing, states, slots } = await queue.playlistCapacity(data.items);
    snapshots.set(token, { owner, data, until: now() + 2 * 60 * 60 * 1000 });
    return { ...data, token, slots, limit: LIMITS.OWNER_OPEN_LIMIT, items: data.items.map(item => ({
      ...item, existing: existing.has(item.video_id), job: states.get(item.video_id) || null
    })) };
  }
  async function enqueue(owner, token, ids) {
    expire();
    const snap = snapshots.get(token);
    if (!snap || snap.owner !== owner) fail('EXPIRED', 409);
    if (!Array.isArray(ids) || !ids.length || ids.length > LIMITS.OWNER_OPEN_LIMIT) fail('SELECTION');
    const selected = new Set(ids);
    const items = snap.data.items.filter(x => !x.reason && selected.has(x.video_id));
    if (items.length !== ids.length) fail('SELECTION');
    return queue.enqueuePlaylist(owner, items, snap.data.channel);
  }
  return { preview, enqueue };
}
module.exports = { createPlaylistPreview, playlistId, readCatalog };
