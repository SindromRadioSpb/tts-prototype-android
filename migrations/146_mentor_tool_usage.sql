-- Daily totals of assistant tool calls. No learner, connection or argument is stored.
CREATE TABLE IF NOT EXISTS mentor_tool_usage (
  day TEXT NOT NULL,
  tool TEXT NOT NULL,
  outcome TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0 CHECK(calls>=0),
  PRIMARY KEY(day,tool,outcome)
) WITHOUT ROWID;
