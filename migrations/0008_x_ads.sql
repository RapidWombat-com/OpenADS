-- Rebuild the two parent tables and their referencing children with FKs enabled.
-- The shadow children reference the shadow parents before any rows are copied.
-- Drop old children before old parents so SQLite's DROP cascades remove no data.
-- OAuth state and pending switches are still Google/Meta only.

CREATE TABLE connection_v3 (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('google_ads', 'meta_ads', 'x_ads')),
  -- Google: OpenID Connect subject. Meta: app-scoped user ID. X: owner-grant marker.
  provider_subject TEXT NOT NULL CHECK (length(provider_subject) BETWEEN 1 AND 255),
  provider_email TEXT CHECK (provider_email IS NULL OR length(provider_email) <= 320),
  -- Display name of the provider account (Meta: the Facebook user's name).
  provider_name TEXT CHECK (provider_name IS NULL OR length(provider_name) <= 256),
  -- "v1.<iv>.<ciphertext>" (base64url), AES-256-GCM, bound to workspace + connection id.
  -- Google: refresh token. Meta: long-lived user access token. X: four OAuth 1.0a credentials.
  refresh_token_ciphertext TEXT NOT NULL CHECK (length(refresh_token_ciphertext) BETWEEN 1 AND 8192),
  token_key_id TEXT NOT NULL CHECK (length(token_key_id) BETWEEN 1 AND 64),
  -- When the stored grant stops working (Meta: token or data-access expiry); NULL when unknown/never.
  token_expires_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'error', 'expired')),
  created_by_email TEXT NOT NULL,
  accounts_discovered_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (workspace_id, id)
);

CREATE TABLE connected_account_v3 (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  -- Google/Meta IDs are digits. X Ads uses base-36 account identifiers.
  customer_id TEXT NOT NULL CHECK (length(customer_id) BETWEEN 1 AND 20 AND customer_id NOT GLOB '*[^0-9a-z]*'),
  descriptive_name TEXT CHECK (descriptive_name IS NULL OR length(descriptive_name) <= 1024),
  currency_code TEXT CHECK (currency_code IS NULL OR length(currency_code) = 3),
  time_zone TEXT CHECK (time_zone IS NULL OR length(time_zone) <= 64),
  is_manager INTEGER NOT NULL CHECK (is_manager IN (0, 1)),
  -- Google statuses, plus Meta's account_status values (1 ACTIVE is stored as ENABLED).
  account_status TEXT NOT NULL CHECK (account_status IN ('ENABLED', 'CANCELED', 'SUSPENDED', 'CLOSED', 'UNKNOWN',
    'UNREADABLE', 'DISABLED', 'UNSETTLED', 'PENDING_RISK_REVIEW', 'PENDING_SETTLEMENT', 'IN_GRACE_PERIOD', 'PENDING_CLOSURE')),
  login_customer_id TEXT NOT NULL CHECK (length(login_customer_id) BETWEEN 1 AND 20 AND login_customer_id NOT GLOB '*[^0-9a-z]*'),
  manager_customer_id TEXT CHECK (manager_customer_id IS NULL OR (length(manager_customer_id) BETWEEN 1 AND 20 AND manager_customer_id NOT GLOB '*[^0-9]*')),
  -- Meta: the business portfolio that owns the ad account, when Meta returns it.
  business_id TEXT CHECK (business_id IS NULL OR (length(business_id) BETWEEN 1 AND 32 AND business_id NOT GLOB '*[^0-9]*')),
  business_name TEXT CHECK (business_name IS NULL OR length(business_name) <= 1024),
  eligible INTEGER NOT NULL CHECK (eligible IN (0, 1)),
  selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1) AND (selected = 0 OR eligible = 1)),
  discovered_at INTEGER NOT NULL,
  stale_since INTEGER,
  FOREIGN KEY (workspace_id, connection_id) REFERENCES connection_v3 (workspace_id, id) ON DELETE CASCADE,
  UNIQUE (connection_id, customer_id)
);

CREATE UNIQUE INDEX connected_account_workspace_id_v3 ON connected_account_v3 (workspace_id, id);

CREATE TABLE project_account_v2 (
  -- At most one project per account.
  connected_account_id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (workspace_id, project_id) REFERENCES project (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, connected_account_id) REFERENCES connected_account_v3 (workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE pending_connection_v2 (
  -- Random id; part of the encryption context of token_ciphertext.
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('google_ads', 'meta_ads')),
  -- The connection (and its provider identity) this change would replace.
  replaces_connection_id TEXT NOT NULL,
  replaces_subject TEXT NOT NULL CHECK (length(replaces_subject) BETWEEN 1 AND 255),
  -- The new provider identity (Google: OIDC subject and email; Meta: app-scoped user ID and name).
  provider_subject TEXT NOT NULL CHECK (length(provider_subject) BETWEEN 1 AND 255),
  provider_email TEXT CHECK (provider_email IS NULL OR length(provider_email) <= 320),
  provider_name TEXT CHECK (provider_name IS NULL OR length(provider_name) <= 256),
  -- "v1.<iv>.<ciphertext>", AES-256-GCM, bound to workspace + this row's id (not a connection id).
  token_ciphertext TEXT NOT NULL CHECK (length(token_ciphertext) BETWEEN 1 AND 8192),
  token_key_id TEXT NOT NULL CHECK (length(token_key_id) BETWEEN 1 AND 64),
  token_expires_at INTEGER,
  -- JSON: the accounts the new login discovered ({ accounts, incompleteLogins }).
  discovery TEXT NOT NULL CHECK (length(discovery) BETWEEN 2 AND 2000000),
  created_by_email TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at AND expires_at - created_at <= 600000),
  UNIQUE (workspace_id, provider),
  -- Disconnecting (deleting) the connection discards its pending change too.
  FOREIGN KEY (workspace_id, replaces_connection_id) REFERENCES connection_v3 (workspace_id, id) ON DELETE CASCADE
);

INSERT INTO connection_v3 (id, workspace_id, provider, provider_subject, provider_email, provider_name,
  refresh_token_ciphertext, token_key_id, token_expires_at, status, created_by_email, accounts_discovered_at, created_at, updated_at)
SELECT id, workspace_id, provider, provider_subject, provider_email, provider_name,
  refresh_token_ciphertext, token_key_id, token_expires_at, status, created_by_email, accounts_discovered_at, created_at, updated_at
FROM connection;
INSERT INTO connected_account_v3 (id, workspace_id, connection_id, customer_id, descriptive_name,
  currency_code, time_zone, is_manager, account_status, login_customer_id, manager_customer_id,
  business_id, business_name, eligible, selected, discovered_at, stale_since)
SELECT id, workspace_id, connection_id, customer_id, descriptive_name, currency_code, time_zone,
  is_manager, account_status, login_customer_id, manager_customer_id, business_id, business_name,
  eligible, selected, discovered_at, stale_since FROM connected_account;
INSERT INTO project_account_v2 SELECT * FROM project_account;
INSERT INTO pending_connection_v2 SELECT * FROM pending_connection;

DROP TABLE pending_connection;
DROP TABLE project_account;
DROP TABLE connected_account;
DROP TABLE connection;
ALTER TABLE connection_v3 RENAME TO connection;
ALTER TABLE connected_account_v3 RENAME TO connected_account;
ALTER TABLE project_account_v2 RENAME TO project_account;
ALTER TABLE pending_connection_v2 RENAME TO pending_connection;

CREATE UNIQUE INDEX connection_workspace_provider ON connection (workspace_id, provider);
CREATE INDEX connected_account_workspace ON connected_account (workspace_id, connection_id, selected);
CREATE INDEX project_account_project ON project_account (workspace_id, project_id);
CREATE INDEX pending_connection_expiry ON pending_connection (expires_at);
CREATE INDEX pending_connection_replaces ON pending_connection (workspace_id, replaces_connection_id);

-- Keep the original numeric-ID constraint for the existing providers.
CREATE TRIGGER connected_account_numeric_insert BEFORE INSERT ON connected_account
WHEN (NEW.customer_id GLOB '*[^0-9]*' OR NEW.login_customer_id GLOB '*[^0-9]*')
  AND EXISTS (SELECT 1 FROM connection WHERE workspace_id = NEW.workspace_id
    AND id = NEW.connection_id AND provider IN ('google_ads', 'meta_ads'))
BEGIN
  SELECT RAISE(ABORT, 'Expected a numeric ad account ID');
END;
CREATE TRIGGER connected_account_numeric_update BEFORE UPDATE OF customer_id, login_customer_id, connection_id ON connected_account
WHEN (NEW.customer_id GLOB '*[^0-9]*' OR NEW.login_customer_id GLOB '*[^0-9]*')
  AND EXISTS (SELECT 1 FROM connection WHERE workspace_id = NEW.workspace_id
    AND id = NEW.connection_id AND provider IN ('google_ads', 'meta_ads'))
BEGIN
  SELECT RAISE(ABORT, 'Expected a numeric ad account ID');
END;
