CREATE TABLE users(
  id serial PRIMARY KEY, username text NOT NULL UNIQUE, pass text NOT NULL, locked boolean NOT NULL DEFAULT false,
  balance bigint NOT NULL DEFAULT 0 CHECK (balance >= 0), -- millionths of a US dollar
  deposit_address text, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE auth_sessions(token_hash text PRIMARY KEY, user_id int NOT NULL REFERENCES users ON DELETE CASCADE, expires timestamptz NOT NULL);
CREATE TABLE attempts(key text NOT NULL, at timestamptz NOT NULL DEFAULT now());
CREATE INDEX attempts_i ON attempts(key, at);

-- Every change to a balance has one ledger row. (kind, ref) is unique, so nothing is credited or refunded twice.
CREATE TABLE ledger(id bigserial PRIMARY KEY, user_id int NOT NULL REFERENCES users ON DELETE CASCADE, amount bigint NOT NULL,
  kind text NOT NULL, ref text NOT NULL, note text, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(kind, ref));
CREATE INDEX ledger_u ON ledger(user_id, id DESC);
CREATE TABLE deposits(id bigserial PRIMARY KEY, user_id int NOT NULL REFERENCES users ON DELETE CASCADE, sig text NOT NULL, asset text NOT NULL,
  amount numeric NOT NULL, usd bigint NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(sig, asset, user_id));

CREATE TABLE chats(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id int NOT NULL REFERENCES users ON DELETE CASCADE,
  title text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX chats_u ON chats(user_id, updated_at DESC);
CREATE TABLE messages(id bigserial PRIMARY KEY, chat_id uuid NOT NULL REFERENCES chats ON DELETE CASCADE, role text NOT NULL, content text NOT NULL DEFAULT '');
CREATE INDEX messages_c ON messages(chat_id, id);

CREATE TABLE rentals(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id int NOT NULL REFERENCES users ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'starting', gpu text NOT NULL, market text NOT NULL, vram int NOT NULL, model text NOT NULL, repo text NOT NULL, files jsonb NOT NULL,
  size_gb real NOT NULL, rate bigint NOT NULL, seconds int NOT NULL, prepaid bigint NOT NULL, cost bigint, eta int NOT NULL,
  deployment_id text, endpoint text, api_key text NOT NULL, job text, start_sent boolean NOT NULL DEFAULT false, stop_requested boolean NOT NULL DEFAULT false,
  started_at timestamptz, ready_at timestamptz, ended_at timestamptz, settled boolean NOT NULL DEFAULT false, error text, created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX one_active_rental ON rentals(user_id) WHERE NOT settled;

-- Some hosts expose the public schema over a REST API. Row level security with no policies blocks that; the owner, which the app connects as, is unaffected.
DO $$ DECLARE t record; BEGIN FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='public' LOOP EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename); END LOOP; END $$;
