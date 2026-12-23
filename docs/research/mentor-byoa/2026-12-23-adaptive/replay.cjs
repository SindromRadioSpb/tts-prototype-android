'use strict';
// Runs in two processes to avoid holding both morphology indices and browser
// fixtures during the corpus pass. Nothing here opens a user session.
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const assert=require('node:assert/strict');
const baseline=require('./baseline.json');
function measure(file,args=[]){
  const output=execFileSync(process.execPath,[path.resolve(__dirname,file),...args],{
    cwd:path.resolve(__dirname,'../../../..'),encoding:'utf8',timeout:180000,maxBuffer:1024*1024,
    stdio:['ignore','pipe','inherit']});
  return JSON.parse(output);
}
const m=measure('benchmark.cjs',process.argv.includes('--public')?['--public']:[]);
assert.deepEqual(m.hashes,baseline.measurement.hashes,'Source revision changed. Compare with a separate baseline.');
assert.deepEqual(m,baseline.measurement,'Aggregate counts have changed. Inspect differences before replacing this reference.');
assert.deepEqual(measure('reader-parity.cjs'),baseline.reader,'Reader keys or comparison groups have changed.');
console.log('PASS: source hashes, aggregate counts, profile controls, lexical routes and isolated reader keys match the frozen report.');
