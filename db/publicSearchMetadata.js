'use strict';
// The same allowlist as MediathequeMetadata.projectionSql, evaluated once per
// immutable public snapshot in the background worker. No source body escapes.
const Metadata = require('../public/js/mediatheque-metadata');
const Catalog = require('../public/js/catalog-discovery-core');
function object(value) {
  if (typeof value === 'string') { try { value=JSON.parse(value); } catch (_) { return {}; } }
  return value && typeof value==='object' ? value : {};
}
function projectMetadata(text) {
  const meta=object(text.source_meta ?? text.source_meta_json);
  const table=object(text.table_model_meta ?? text.table_model_meta_json);
  const fields=(...paths)=>{
    for (const path of paths) {
      const parts=path.split('.');
      for (const root of [meta,table]) {
        const value=parts.reduce((a,k)=>a?.[k],root);
        if (value!=null) return value;
      }
    }
  };
  const raw={
    videoId:Object.hasOwn(meta,'playback_source') ? meta.playback_source?.history?.at?.(-1)?.source?.video_id :
      fields('source.audio.video.videoId','source.captions.video.videoId','audio.video.videoId'),
    mime:fields('publication_media.mime','source.audio.media.mime','source.captions.media.mime','audio.media.mime'),
    durationSeconds:fields('source.audio.durationSec','source.audio.media.durationSec','source.audio.media.duration_seconds',
      'source.captions.media.durationSec','source.captions.durationSec','source.youtube.duration_seconds','youtube.duration_seconds'),
    source:fields('source.audio.video.author','source.audio.video.channelTitle','source.captions.video.author',
      'source.captions.video.channelTitle','source.youtube.author','youtube.author','author'),
    language:fields('source.audio.language','source.captions.captions.language','source.captions.language','source.language','language'),
    hasCaptions:fields('source.captions')!=null,
    originalDate:fields('source.audio.video.publishedAt','source.youtube.published_at','youtube.published_at')
  };
  const rows=Array.isArray(text.rows) ? text.rows : [];
  const tags=object(text.tags ?? text.tags_json);
  const clean=Array.isArray(tags) ? tags : [];
  const topic=String(text.topic || '').slice(0,256);
  const providers=[...new Set(rows.map(r=>r?.translation_provider).filter(v=>typeof v==='string').map(v=>v.slice(0,64)))];
  return {
    catalog:{media:Metadata.normalize(raw),topic,has_media_file:Number(text.source_meta?.publication_media?.sha256!=null),
      has_translation:Number(rows.some(r=>String(r?.russian ?? r?.ru ?? '').trim().length>0)),
      tags:clean.filter(s=>typeof s==='string').map(s=>s.slice(0,80)).slice(0,30)},
    facets:{level:String(text.level || '').slice(0,64),topic,rows_count:rows.length,
      tags:[...new Set(clean.map(s=>String(s).trim().slice(0,64)).filter(Boolean))].slice(0,64),
      translation_providers:Catalog.translationProvenance({translation_providers:providers.join(',')}).providers.slice(0,16)}
  };
}
module.exports={projectMetadata};
