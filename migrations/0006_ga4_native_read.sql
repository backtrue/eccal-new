BEGIN;

CREATE TABLE ga4_connections (
  connection_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  generation integer NOT NULL DEFAULT 0,
  status varchar NOT NULL DEFAULT 'disconnected',
  provider varchar,
  credential_envelope text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ga4_generation_nonnegative CHECK (generation >= 0),
  CONSTRAINT ga4_active_material CHECK (
    status <> 'active' OR (credential_envelope IS NOT NULL AND provider IS NOT NULL)
  )
);

COMMIT;
