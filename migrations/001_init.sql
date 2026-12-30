CREATE TABLE IF NOT EXISTS users (
  id             INTEGER PRIMARY KEY,
  username       TEXT    NOT NULL UNIQUE,
  password_hash  TEXT    NOT NULL,
  display_name   TEXT    NOT NULL,
  is_super_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_super_admin IN (0, 1)),
  is_active      INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  token_version  INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT    NOT NULL,
  updated_at     TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS workspaces (
  id          INTEGER PRIMARY KEY,
  name        TEXT    NOT NULL UNIQUE,
  description TEXT    NOT NULL DEFAULT '',
  status      TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at  TEXT    NOT NULL,
  updated_at  TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
  user_id      INTEGER NOT NULL REFERENCES users(id),
  role         TEXT    NOT NULL CHECK (role IN ('workspace_admin', 'member')),
  created_at   TEXT    NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_members_user ON workspace_members(user_id, workspace_id);

CREATE TABLE IF NOT EXISTS number_templates (
  id           INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
  name         TEXT    NOT NULL,
  blocks_json  TEXT    NOT NULL,
  sample       TEXT    NOT NULL,
  pad_width    INTEGER NOT NULL DEFAULT 0 CHECK (pad_width >= 0),
  max_number   INTEGER NOT NULL DEFAULT 0 CHECK (max_number >= 0),
  status       TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by   INTEGER NOT NULL,
  created_at   TEXT    NOT NULL,
  updated_at   TEXT    NOT NULL,
  UNIQUE (workspace_id, name)
);

CREATE TABLE IF NOT EXISTS number_sequences (
  workspace_id INTEGER NOT NULL,
  template_id  INTEGER NOT NULL REFERENCES number_templates(id),
  next_number  INTEGER NOT NULL CHECK (next_number >= 1),
  PRIMARY KEY (workspace_id, template_id)
);

CREATE TABLE IF NOT EXISTS document_numbers (
  id             INTEGER PRIMARY KEY,
  workspace_id   INTEGER NOT NULL,
  template_id    INTEGER NOT NULL,
  number         INTEGER NOT NULL,
  status         TEXT    NOT NULL CHECK (status IN ('available', 'reserved', 'allocated')),
  application_id INTEGER,
  reserved_by    INTEGER,
  reserved_at    TEXT,
  allocated_at   TEXT,
  created_at     TEXT    NOT NULL,
  UNIQUE (workspace_id, template_id, number)
);
CREATE INDEX IF NOT EXISTS idx_numbers_pool
  ON document_numbers (workspace_id, template_id, status, number);

CREATE TABLE IF NOT EXISTS applications (
  id                  INTEGER PRIMARY KEY,
  workspace_id        INTEGER NOT NULL,
  template_id         INTEGER NOT NULL,
  number              INTEGER NOT NULL,
  title               TEXT    NOT NULL,
  remark              TEXT    NOT NULL DEFAULT '',
  void_reason         TEXT    NOT NULL DEFAULT '',
  applicant_id        INTEGER,
  applicant_name      TEXT    NOT NULL,
  display_snapshot    TEXT    NOT NULL,
  blocks_snapshot     TEXT    NOT NULL,
  status              TEXT    NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'voided')),
  review_comment      TEXT    NOT NULL DEFAULT '',
  reviewed_by         INTEGER,
  reviewed_at         TEXT,
  applied_at          TEXT    NOT NULL,
  is_imported         INTEGER NOT NULL DEFAULT 0 CHECK (is_imported IN (0, 1)),
  idempotency_key     TEXT,
  created_at          TEXT    NOT NULL,
  updated_at          TEXT    NOT NULL,
  FOREIGN KEY (workspace_id, template_id, number)
    REFERENCES document_numbers(workspace_id, template_id, number)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_app_idem
  ON applications (workspace_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_app_ws
  ON applications (workspace_id, status, applied_at);
CREATE INDEX IF NOT EXISTS idx_app_applicant
  ON applications (workspace_id, applicant_id, applied_at);
CREATE INDEX IF NOT EXISTS idx_app_template
  ON applications (workspace_id, template_id, status);

CREATE TABLE IF NOT EXISTS audit_logs (
  id           INTEGER PRIMARY KEY,
  workspace_id INTEGER,
  actor_id     INTEGER,
  action       TEXT    NOT NULL,
  target_type  TEXT    NOT NULL,
  target_id    INTEGER,
  detail       TEXT    NOT NULL DEFAULT '{}',
  ip           TEXT    NOT NULL DEFAULT '',
  created_at   TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_ws ON audit_logs (workspace_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs (action, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs (created_at);

CREATE TABLE IF NOT EXISTS seed_batches (
  id              INTEGER PRIMARY KEY,
  created_by      INTEGER NOT NULL,
  config          TEXT    NOT NULL,
  workspace_ids   TEXT    NOT NULL,
  user_ids        TEXT    NOT NULL,
  template_ids    TEXT    NOT NULL,
  application_ids TEXT    NOT NULL,
  created_at      TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);
