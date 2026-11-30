CREATE TABLE IF NOT EXISTS presence (id TEXT PRIMARY KEY, last_seen INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS presence_last_seen ON presence(last_seen);
CREATE TABLE IF NOT EXISTS presence_counts (singleton INTEGER PRIMARY KEY CHECK(singleton=1), counts TEXT NOT NULL, updated_at INTEGER NOT NULL);
INSERT OR IGNORE INTO presence_counts VALUES (1,'{"daily":0,"now":0,"min5":0,"min15":0,"min60":0}',0);
