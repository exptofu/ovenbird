ALTER TABLE walks ADD COLUMN walk_type TEXT NOT NULL DEFAULT 'birds-georgia' CHECK (walk_type IN ('birds-georgia', 'unaffiliated'));
