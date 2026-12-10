-- Destructive; only for disposable local fixtures. Roll back application code with schema intact.
DROP TABLE IF EXISTS assistant_order_events;
DROP TABLE IF EXISTS assistant_order_parts;
DROP TABLE IF EXISTS assistant_orders;
