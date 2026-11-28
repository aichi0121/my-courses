CREATE TABLE IF NOT EXISTS schedules (
  uid TEXT PRIMARY KEY,
  events TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  endpoint TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  subscription TEXT NOT NULL,
  sent_date TEXT,
  tested_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS devices_uid ON devices(uid);
