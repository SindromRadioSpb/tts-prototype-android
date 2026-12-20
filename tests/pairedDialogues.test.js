'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const express=require('express'),fs=require('node:fs'),path=require('node:path');
const Scene=require('../public-pairs');
const Public=require('../assistant/publicPractice');
const Lang=require('../public/js/practice-language');
const clips=require('../public/practice/clips.json');
const origin='https://linguistpro.kolosei.com';

test('every role gets the same public scenario, two real endings and a distinct follow-up',()=>{
  const paths=new Set(Scene.paths);
  assert.equal(paths.size,73);assert.ok(paths.has('/together/'));
  const index=Scene.collection();
  assert.equal((index.match(/<article>/g)||[]).length,24);
  for(const topic of Public.course.lessons){
    for(let i=0;i<topic.scenes.length;i++){
      const a=Scene.activity(topic.id,String(i+1));
      assert.equal(a.index,i);assert.equal(a.id,topic.id);
      assert.notEqual(a.lead,a.reply);
      assert.ok(paths.has(a.path)&&paths.has(a.swap));assert.notEqual(a.swap,a.path);
      assert.ok(![i,(i+1)%3].includes(a.check));
      assert.equal(a.branch.choices.length,2);
      assert.notEqual(a.branch.choices[0].ru,a.branch.choices[1].ru);
      assert.notEqual(a.branch.choices[0].end.he,a.branch.choices[1].end.he);
      assert.ok(index.includes('href="'+a.path+'"'));
      const html=Scene.render(a);
      const json=html.match(/<script type="application\/json" id="publicScene">(.+?)<\/script>/)[1];
      assert.deepEqual(JSON.parse(json),a);
      assert.ok(html.includes('rel="canonical" href="'+origin+a.path+'"'));
      assert.ok(html.includes('property="og:url" content="'+origin+a.path+'"'));
      assert.ok(html.includes('property="og:image" content="'+origin+'/practice/together.jpg"'));
      const links=Public.start({lesson_id:topic.id,scene:i},origin).pair;
      assert.deepEqual(links,{lead_role_ru:a.lead,reply_role_ru:a.reply,lead_url:origin+a.path+'#lead',reply_url:origin+a.path+'#reply'});
      const check=Lang.parseAssignment(Public.course,'#lesson='+topic.id+'&scene='+a.check+'&skill=use&from=pair');
      assert.ok(check&&check.scene===a.check&&check.from==='pair'&&check.skill==='use');
      const pack=clips.packs[topic.id];
      for(const key of [a.id+'.'+i+'.prompt',a.id+'.'+i+'.example',a.follow+'.question',
        ...[0,1].flatMap(n=>[a.follow+'.'+n+'.say',a.follow+'.'+n+'.end'])]){
        assert.ok(!!clips.clips[key]&&pack.entries[key][1]>1024,key);
      }
    }
  }
});

test('pair invite routes are restricted to authored scenarios, independent of user cookies or the location query',async t=>{
  const app=express();Scene.install(app);
  const server=await new Promise(r=>{const h=app.listen(0,'127.0.0.1',()=>r(h));});
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const clean=await fetch(base+'/together/without/1');
  assert.equal(clean.status,200);
  assert.match(clean.headers.get('permissions-policy'),/microphone=\(\)/);
  assert.match(clean.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.equal(clean.headers.get('referrer-policy'),'no-referrer');
  const alt=await fetch(base+'/together/without/1?answer=PRIVATE&score=100',{headers:{cookie:'test_synthetic=PRIVATE'}});
  assert.equal(alt.headers.get('set-cookie'),null);assert.equal(await clean.text(),await alt.text());
  for(const s of ['without/0','without/01','without/4','unknown/2','without/1/secret','__proto__/1']){
    const res=await fetch(base+'/together/'+s);assert.equal(res.status,404);assert.doesNotMatch(await res.text(),/publicScene|secret/);
  }
  const page=Scene.render(Scene.activity('hello','3'));
  for(const match of page.matchAll(/(?:href|src)="(\/(?:js|css|practice|icons|fonts)\/[^"?]+)(?:\?[^"]*)?"/g)){
    assert.ok(fs.statSync(path.join(__dirname,'../public',match[1])).isFile());
  }
  assert.equal(Scene.activity('without',['1']),null);
  assert.equal(Scene.activity('toString','1'),null);
});

test('the public sitemap includes all role landing pages and never embeds a participant choice',()=>{
  const xml=require('../public-work-seo').sitemap([],path.join(__dirname,'../.tmp/no-corpus-here'));
  for(const href of Scene.paths)assert.ok(xml.includes('<loc>'+origin+href+'</loc>'),href);
  assert.doesNotMatch(xml,/#lead|#reply|choice=/);
});
