'use strict';

const crypto = require('node:crypto');
const string = maxLength => ({ type: 'string', minLength: 1, maxLength });
const fields = {
  title: string(200), source_name: string(200), page: { type: 'integer', minimum: 1, maximum: 10000 },
  source_he: string(2000), translation: string(2000), goal: string(500), explanation: string(4000),
  example: string(3000), question: string(1000), choices: { type: 'array', minItems: 2, maxItems: 5, items: string(450) },
  correct: { type: 'integer', minimum: 1, maximum: 5, description: '1-based correct choice' }, feedback: string(2000)
};
const inputSchema = { type: 'object', required: Object.keys(fields), additionalProperties: false,
  properties: { ...fields, catalog: require('./catalogFields').catalogSchema, source_ref: { ...string(1000), description: 'Optional private page reference provided by the learner in LinguistPro.' } } };

function chapterFrom(a) {
  const c = {};
  for (const [key, spec] of Object.entries(fields)) {
    const v = a[key];
    if (spec.type === 'string') {
      if (typeof v !== 'string' || !v.trim() || v.length > spec.maxLength) return null;
      c[key] = v.trim();
    } else if (spec.type === 'integer') {
      if (!Number.isInteger(v) || v < spec.minimum || v > spec.maximum) return null;
      c[key] = v;
    } else {
      if (!Array.isArray(v) || v.length < 2 || v.length > 5 ||
          v.some(x => typeof x !== 'string' || !x.trim() || x.length > 450)) return null;
      c[key] = v.map(x => x.trim());
    }
  }
  if (c.correct > c.choices.length || new Set(c.choices).size !== c.choices.length || !/[א-ת]/u.test(c.source_he)) return null;
  return c;
}

function validJPEG(b) {
  if (b.length < 20 || b.readUInt16BE(0)!==0xffd8 || b.readUInt16BE(b.length-2)!==0xffd9) return false;
  let i=2;
  while (i+4 < b.length && b[i++]===0xff) {
    while(i<b.length && b[i]===0xff) i++;
    const marker=b[i++];
    if(i+2>b.length) return false;
    const size=b.readUInt16BE(i);
    if(size<2 || i+size>b.length) return false;
    if([0xc0,0xc1,0xc2].includes(marker)) {
      if(size<8) return false;
      const height=b.readUInt16BE(i+3), width=b.readUInt16BE(i+5);
      return height>0 && width>0 && height<=4096 && width<=4096 && height*width<=8000000;
    }
    i+=size;
  }
  return false;
}

// Temporary handoff of one learner-selected image. Completed chapters carry their own private copy.
function sourcePages() {
  const pages = new Map();
  const tickets = new Map();
  function expire() {
    for (const [token, t] of tickets) if (t.until <= Date.now()) tickets.delete(token);
    for (const [id, p] of pages) if (p.until <= Date.now()) pages.delete(id);
  }
  return {
    prepare(owner) {
      expire();
      if (tickets.size >= 40 || [...tickets.values()].filter(t => t.owner===owner).length >= 4) return null;
      const token=crypto.randomBytes(32).toString('base64url');
      tickets.set(token,{owner,until:Date.now()+5*60000});
      return token;
    },
    ticketOwner(token) { expire(); return tickets.get(token)?.owner; },
    upload(token,bytes) {
      expire();
      const ticket=tickets.get(token);
      if (!ticket || !Buffer.isBuffer(bytes) || bytes.length>510000) return null;
      const ref=this.put(ticket.owner,'data:image/jpeg;base64,'+bytes.toString('base64'));
      if(ref) tickets.delete(token);
      return ref;
    },
    put(owner, image) {
      expire();
      if (typeof image !== 'string' || image.length > 700000 || !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/=]+$/.test(image)) return null;
      if (!validJPEG(Buffer.from(image.slice('data:image/jpeg;base64,'.length),'base64'))) return null;
      if (pages.size >= 40 || [...pages.values()].filter(p => p.owner === owner).length >= 5) return null;
      const ref = crypto.randomUUID();
      pages.set(ref, { owner, image, until: Date.now() + 30 * 60000 });
      return ref;
    },
    read(owner, ref) { expire(); const p = pages.get(ref); return p?.owner === owner ? p.image : null; }
  };
}
module.exports = { chapterFrom, inputSchema, sourcePages, validJPEG };
