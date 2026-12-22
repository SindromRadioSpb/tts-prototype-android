-- Preserve historical owner deletion as a terminal queue state. Purge rows
-- are explicit owner-delete evidence; a missing/unlisted live work alone is
-- not evidence (a corpus can be temporarily withdrawn or a work unplaced).
UPDATE media_jobs SET status='owner_deleted', error_code=NULL, error_detail=NULL,
  dot_editor_id=NULL,dot_lease_until=NULL,dot_lease_generation=NULL,
  updated_at=MAX(strftime('%Y-%m-%dT%H:%M:%fZ','now'),COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ',
    MAX(media_jobs.updated_at,COALESCE((SELECT MAX(t.updated_at) FROM mentor_tasks t
      WHERE t.job_id=media_jobs.job_id AND t.audience='public'),media_jobs.updated_at)),'+0.001 seconds'),''))
WHERE status IN ('published','withdrawn') AND EXISTS(
  SELECT 1 FROM published_corpora c
  JOIN published_corpus_edition_purges p ON p.corpus_id=c.corpus_id AND p.public_work_id=media_jobs.published_work_id
  WHERE c.slug=media_jobs.published_slug AND NOT EXISTS(
    SELECT 1 FROM published_corpus_edition_items ei WHERE c.status='PUBLISHED'
    AND ei.edition_id=c.current_edition_id AND ei.public_work_id=p.public_work_id AND ei.public_read_allowed=1
  )
);
UPDATE mentor_tasks SET status='owner_deleted',updated_at=MAX(updated_at,
  (SELECT j.updated_at FROM media_jobs j WHERE j.job_id=mentor_tasks.job_id))
WHERE audience='public' AND status<>'owner_deleted' AND job_id IN
  (SELECT job_id FROM media_jobs WHERE status='owner_deleted');