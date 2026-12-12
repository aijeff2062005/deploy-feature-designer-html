"""Schema ``core``: the single source of truth for users and projects."""

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,          -- later: Keycloak `sub`
  username       TEXT UNIQUE NOT NULL,
  display_name   TEXT NOT NULL,
  email          TEXT NOT NULL DEFAULT '',
  password_hash  TEXT,                      -- AUTH_MODE=mock only
  platform_roles TEXT[] NOT NULL DEFAULT '{}',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS huly_account_links (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  huly_account_id TEXT NOT NULL UNIQUE,
  huly_identity TEXT NOT NULL DEFAULT '',
  workspace TEXT NOT NULL,
  token_ciphertext TEXT,
  auth_method TEXT NOT NULL DEFAULT 'token',
  linked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE huly_account_links ALTER COLUMN token_ciphertext DROP NOT NULL;
ALTER TABLE huly_account_links ADD COLUMN IF NOT EXISTS auth_method TEXT NOT NULL DEFAULT 'token';
CREATE TABLE IF NOT EXISTS huly_oauth_states (
  state_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_verifier TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS projects (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  huly_url    TEXT NOT NULL DEFAULT '',
  huly_project_id TEXT NOT NULL DEFAULT '',
  huly_project_name TEXT NOT NULL DEFAULT '',
  created_by  TEXT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ
);
ALTER TABLE projects ADD COLUMN IF NOT EXISTS huly_url TEXT NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS huly_project_id TEXT NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS huly_project_name TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS project_wiki_bootstrap (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready','failed')),
  template_version TEXT,
  error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS project_members (
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_role TEXT NOT NULL,
  added_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id, project_role)
);
CREATE INDEX IF NOT EXISTS idx_project_members_user ON project_members(user_id);
-- PM = one person doing BA and Design (the default role).
ALTER TABLE project_members DROP CONSTRAINT IF EXISTS project_members_project_role_check;
ALTER TABLE project_members ADD CONSTRAINT project_members_project_role_check
  CHECK (project_role IN ('PM','BA','DESIGNER','REVIEWER','ADMIN'));
"""
