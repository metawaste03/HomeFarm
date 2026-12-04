-- WhatsApp bot slice 2: AI questions and voice notes.
-- One row per AI call (an answered/parsed message, or a voice note turned into text),
-- for cost tracking, the daily question cap, and safety review of answers.
-- Only the bot (service role) reads and writes this table.

CREATE TABLE IF NOT EXISTS public.wa_ai_calls (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    wa_id text NOT NULL,
    user_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('advisor', 'transcribe')),
    input_text text,
    output_text text,
    answered boolean NOT NULL DEFAULT false,   -- advisor gave a real answer (counts toward the question cap)
    needs_vet boolean NOT NULL DEFAULT false,  -- the answer told the farmer to see a vet
    model text,
    kb_version text,
    stop_reason text,
    input_tokens integer,
    output_tokens integer,
    cache_read_tokens integer,
    audio_seconds numeric,
    error text,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS wa_ai_calls_wa_id_created ON public.wa_ai_calls (wa_id, created_at DESC);

ALTER TABLE public.wa_ai_calls ENABLE ROW LEVEL SECURITY;
-- No policies: farmers and the app cannot read it; the bot uses the service role.
