'use strict';
// How many News packs one uploader may hand in per hour — one counter for the HTTP upload (news/newsRoutes.js)
// and the editor connector's news_publish (editor/tools.js), so the two ways in share one budget.
function createPackRate({ limitPerHour = 20, now = () => Date.now() } = {}) {
  const times = new Map();
  // true = over the limit (nothing counted); false = counted now.
  function over(actorId) {
    const t = now(), list = (times.get(actorId) || []).filter(x => t - x < 3600 * 1000);
    if (list.length >= limitPerHour) { times.set(actorId, list); return true; }
    list.push(t); times.set(actorId, list); return false;
  }
  return { over };
}
module.exports = { createPackRate };
