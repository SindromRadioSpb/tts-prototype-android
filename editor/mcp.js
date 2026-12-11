'use strict';
// /mcp/editor — the owner's editorial connector (plan docs/superpowers/plans/2026-12-11-editor-connector.md, Task 3).
// Stateless Streamable HTTP, the transport of assistant/mcp.js. Only a bearer of an editor-scope connection
// (assistant/oauth.js, owner only) reaches it; every tool acts as that connection's own news editor.
const { Server, createMcpHandler } = require('@modelcontextprotocol/server');
const { toNodeHandler } = require('@modelcontextprotocol/node');
const { EDITOR_MCP_PATH, EDITOR_PR_PATH } = require('../assistant/oauth');
const { readBody, PROTOCOLS } = require('../assistant/mcp');

// A correction batch may be up to 2 MB, as on the editor's REST route.
const MAX_BODY_BYTES = 2 * 1024 * 1024;

// actorFor(principal) → the editor actor (editor/identity.js) or null when the connection's editor was revoked.
function installEditorMcp(rawApp, { origin, oauth, actorFor, tools, audit = () => {} }) {
  const app = require('../assistant/safeRoutes').safeRoutes(rawApp, () => ({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error.' }, id: null }));
  const challenge = req => `Bearer resource_metadata="${origin(req)}${EDITOR_PR_PATH}"`;
  const names = new Set(tools.TOOLS.map(t => t.name));

  function protocolServer(actor, bytes) {
    const server = new Server({ name: 'linguistpro-editor', version: '1.0.0' },
      { capabilities: { tools: { listChanged: false } }, supportedProtocolVersions: PROTOCOLS });
    server.setRequestHandler('tools/list', async () => ({ tools: tools.TOOLS }));
    server.setRequestHandler('tools/call', async (request) => {
      const name = String(request.params && request.params.name || '');
      const args = request.params && request.params.arguments && typeof request.params.arguments === 'object' ? request.params.arguments : {};
      const out = names.has(name) ? await tools.call(actor, name, args) : { ok: false, error: 'UNKNOWN_TOOL' };
      try { audit('editor_mcp_tool', actor.id, { tool: name, bytes, ok: !(out && out.ok === false), error: out && out.ok === false ? out.error : undefined }); } catch (_) {}
      const text = JSON.stringify(out);
      return out && out.ok === false ? { isError: true, content: [{ type: 'text', text }], structuredContent: out } : { content: [{ type: 'text', text }], structuredContent: out };
    });
    return server;
  }

  app.all(EDITOR_MCP_PATH, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') return res.status(405).set('Allow', 'POST').json({ error: 'METHOD_NOT_ALLOWED' });
    const principal = await oauth.verifyBearer(req, { scope: 'editor' });
    const actor = principal ? await actorFor(principal) : null;
    if (!actor) return res.status(401).set('WWW-Authenticate', challenge(req)).json({ error: 'invalid_token' });
    let raw, body;
    // A JSON parser mounted before us (review C1) has already read the stream: reading it again would wait forever.
    if (req._body && req.body !== undefined) {
      raw = Buffer.from(JSON.stringify(req.body));
      if (raw.length > MAX_BODY_BYTES) return res.status(413).json({ jsonrpc: '2.0', error: { code: -32700, message: 'Request too large or unreadable.' }, id: null });
    } else try { raw = await readBody(req, MAX_BODY_BYTES); }
    catch (e) { return res.status(e.code === 'TOO_LARGE' ? 413 : 400).json({ jsonrpc: '2.0', error: { code: -32700, message: 'Request too large or unreadable.' }, id: null }); }
    try { body = JSON.parse(raw.toString('utf8')); }
    catch (_) { return res.status(400).json({ jsonrpc: '2.0', error: { code: -32700, message: 'Invalid JSON.' }, id: null }); }
    const handler = createMcpHandler(() => protocolServer(actor, raw.length), { legacy: 'stateless', responseMode: 'auto' });
    try { await toNodeHandler(handler)(req, res, body); }
    catch (_) { if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error.' }, id: body && body.id || null }); }
    finally { try { await handler.close(); } catch (_) {} }
  });
}

module.exports = { installEditorMcp, MAX_BODY_BYTES };
