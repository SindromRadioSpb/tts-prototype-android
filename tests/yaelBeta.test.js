'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {betaMode,configuredMode} = require('../yael-staging/routes.cjs');
require('../yael-staging/backend.test.cjs');
require('../yael-staging/trainer.test.cjs');
require('../yael-staging/lessons.test.cjs');
test('YAEL beta rollout recognizes only explicitly configured modes',()=>{
  for(const value of [undefined,null,'OFF','on','enabled,preview',''])assert.equal(betaMode(value),'off');
  assert.equal(betaMode('preview'),'preview');
  assert.equal(betaMode(' enabled '),'enabled');
});

test('operator volume mode is off by default and explicit environment override wins',t=>{
  const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'lp-yael-mode-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  assert.equal(configuredMode(undefined,root),'off');
  const yael=path.join(root,'yael');
  fs.mkdirSync(yael);
  fs.writeFileSync(path.join(yael,'beta.mode'),'enabled\n');
  assert.equal(configuredMode(undefined,root),'enabled');
  assert.equal(configuredMode('off',root),'off');
  assert.equal(configuredMode('preview',root),'preview');
  fs.writeFileSync(path.join(yael,'beta.mode'),'something different\n');
  assert.equal(configuredMode(undefined,root),'off');
});
