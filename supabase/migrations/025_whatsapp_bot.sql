-- WhatsApp bot, slice 1: contacts (conversation state), every message in/out, consent records.
-- Only the bot (service role) touches these tables; no client policies are granted.

CREATE TABLE IF NOT EXISTS wa_contacts (
    wa_id        text PRIMARY KEY,                 -- phone number as WhatsApp sends it, e.g. 2348012345678
    user_id      uuid REFERENCES users(id) ON DELETE CASCADE,
    name         text,
    location     text,                             -- "State, LGA" as typed; used for vet routing later
    language     text NOT NULL DEFAULT 'en',
    step         text NOT NULL DEFAULT 'new',      -- onboarding / conversation step
    draft        jsonb NOT NULL DEFAULT '{}'::jsonb, -- half-finished answers (onboarding, pending log)
    farm_id      uuid REFERENCES farms(id) ON DELETE SET NULL,
    batch_id     uuid REFERENCES batches(id) ON DELETE SET NULL,
    reminders_stopped boolean NOT NULL DEFAULT false,
    last_inbound_at timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS wa_messages (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    wa_id        text NOT NULL,
    direction    text NOT NULL CHECK (direction IN ('in', 'out')),
    wa_message_id text,                            -- Meta's id; unique for inbound so retries are ignored
    kind         text,                             -- text, interactive, audio, image, video, ...
    body         jsonb,
    category     text,                             -- for cost tracking: service, utility, ...
    status       text,                             -- sent / failed (out)
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS wa_messages_inbound_once ON wa_messages (wa_message_id) WHERE direction = 'in';
CREATE INDEX IF NOT EXISTS wa_messages_contact ON wa_messages (wa_id, created_at DESC);

CREATE TABLE IF NOT EXISTS consents (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid REFERENCES users(id) ON DELETE CASCADE,
    wa_id        text,
    consent_type text NOT NULL,                    -- signup_core, later marketplace_optin, ...
    version      text NOT NULL,
    granted      boolean NOT NULL,
    channel      text NOT NULL DEFAULT 'whatsapp',
    created_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE wa_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE consents ENABLE ROW LEVEL SECURITY;

-- Farmers can see their own consent history from the app
DROP POLICY IF EXISTS "Users read own consents" ON consents;
CREATE POLICY "Users read own consents" ON consents FOR SELECT USING (user_id = (select auth.uid()));
