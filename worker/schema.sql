CREATE TABLE IF NOT EXISTS walks (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  walk_type TEXT NOT NULL DEFAULT 'birds-georgia' CHECK (walk_type IN ('birds-georgia', 'unaffiliated')),
  organizer_hash TEXT NOT NULL UNIQUE,
  participant_token TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS responses (
  id INTEGER PRIMARY KEY,
  walk_id INTEGER NOT NULL REFERENCES walks(id) ON DELETE CASCADE,
  identifier TEXT NOT NULL,
  submitted_at INTEGER NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0, 1))
);

CREATE INDEX IF NOT EXISTS responses_walk_id ON responses(walk_id);
