CREATE TABLE IF NOT EXISTS users (
  email TEXT PRIMARY KEY,
  name TEXT,
  picture TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cars (
  user_email TEXT NOT NULL,
  uid TEXT NOT NULL,
  data_json TEXT NOT NULL,
  photo_key TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_email, uid)
);

CREATE INDEX IF NOT EXISTS idx_cars_user ON cars(user_email);

CREATE TABLE IF NOT EXISTS user_meta (
  user_email TEXT PRIMARY KEY,
  match_history_json TEXT,
  lost_pink_slips_json TEXT,
  updated_at INTEGER NOT NULL
);
