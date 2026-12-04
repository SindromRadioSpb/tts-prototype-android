-- Editorial previews do not enqueue jobs or consume the daily pick quota.
ALTER TABLE media_candidates ADD COLUMN preview_ru TEXT;
ALTER TABLE media_candidates ADD COLUMN preview_state TEXT CHECK (preview_state IN ('ready', 'unavailable'));
