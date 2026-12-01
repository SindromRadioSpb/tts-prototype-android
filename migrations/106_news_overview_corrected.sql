-- dot-editor corrections, wave 2 (docs/superpowers/plans/2026-12-01-dot-corrections-w2-news.md): a «Обзор дня»
-- translation dot corrected is marked here ({"title_ru":true,...}) so a later edition pack does not bring the old
-- wording back; the mark is dropped when the outlet changes the article's title.
ALTER TABLE news_overview_items ADD COLUMN corrected_json TEXT;
