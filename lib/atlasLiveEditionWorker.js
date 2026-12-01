'use strict';
// Child process for lib/atlasLiveEdition.buildCorrected: a correction batch hashes ~100 MB and rebuilds the search
// index, which must not stall the server's event loop (review of 3.11.940). One job per process.
const { buildCorrected } = require('./atlasLiveEdition');
process.once('message', async opts => {
  try { process.send({ ok: true, result: await buildCorrected(opts) }, () => process.exit(0)); }
  catch (e) { process.send({ ok: false, code: e && e.code, status: e && e.status, message: String(e && e.message || e), detail: e && e.detail }, () => process.exit(0)); }
});
