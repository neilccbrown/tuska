-- One row per accepted report. No install id, no exact time, no address: `day` is the UTC date it arrived.
CREATE TABLE IF NOT EXISTS reports (
  day TEXT NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  country TEXT NOT NULL,
  app TEXT NOT NULL,
  os TEXT NOT NULL,
  arch TEXT NOT NULL,
  lang TEXT NOT NULL,
  theme TEXT NOT NULL,
  projects INTEGER NOT NULL,
  sessions INTEGER NOT NULL,
  active_minutes INTEGER NOT NULL,
  tasks_created INTEGER NOT NULL,
  tasks_web_app INTEGER NOT NULL,
  archived_done INTEGER NOT NULL,
  archived_archive INTEGER NOT NULL,
  contribute INTEGER NOT NULL,
  engage_sessions INTEGER NOT NULL,
  engage_messages INTEGER NOT NULL,
  runs INTEGER NOT NULL,
  features TEXT NOT NULL,          -- JSON object of counts
  messages_per_task TEXT NOT NULL, -- JSON array, one entry per archived task
  task_minutes TEXT NOT NULL       -- JSON array, one entry per archived task
);
CREATE INDEX IF NOT EXISTS reports_day ON reports (day);

-- Report ids, kept a week only, so a retried send is not counted twice.
CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, day TEXT NOT NULL);
