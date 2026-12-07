-- Nixora Token-Based Schema (500 Daily Token Limit)
-- Run this in your Supabase SQL Editor

-- 1. Usage table (tracks 500 daily tokens & daily images per user)
CREATE TABLE IF NOT EXISTS "Nixora_usage" (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  tokens_used INTEGER NOT NULL DEFAULT 0,
  token_limit INTEGER NOT NULL DEFAULT 500,
  images_used INTEGER NOT NULL DEFAULT 0,
  last_reset_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Token calculation logs (records message length & model for both Nix 5 and Nix 4.1)
CREATE TABLE IF NOT EXISTS "Nixora_token_logs" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  chat_id TEXT,
  model TEXT NOT NULL,
  message_length INTEGER NOT NULL DEFAULT 0,
  tokens_spent INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Chats table
CREATE TABLE IF NOT EXISTS "Nixora_chats" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'New Chat',
  model TEXT NOT NULL DEFAULT 'Nix 5',
  tokens_used INTEGER NOT NULL DEFAULT 0,
  message_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Messages table
CREATE TABLE IF NOT EXISTS "Nixora_messages" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id UUID NOT NULL REFERENCES "Nixora_chats"(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL DEFAULT '',
  image_url TEXT,
  attachments JSONB DEFAULT '[]'::jsonb,
  model TEXT DEFAULT 'Nix 5',
  tokens_spent INTEGER NOT NULL DEFAULT 0,
  is_edited BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Memories table
CREATE TABLE IF NOT EXISTS "Nixora_memories" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  source_chat_id UUID REFERENCES "Nixora_chats"(id) ON DELETE SET NULL,
  summary TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Shared chats table (24-hour PIN-protected shares)
CREATE TABLE IF NOT EXISTS "Nixora_shared_chats" (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id UUID REFERENCES "Nixora_chats"(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'Shared Conversation',
  messages JSONB NOT NULL DEFAULT '[]'::jsonb,
  pin_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enable Row Level Security
ALTER TABLE "Nixora_usage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Nixora_token_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Nixora_chats" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Nixora_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Nixora_memories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Nixora_shared_chats" ENABLE ROW LEVEL SECURITY;

-- RLS Policies
CREATE POLICY "Users manage own Nixora_usage" ON "Nixora_usage"
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users manage own Nixora_token_logs" ON "Nixora_token_logs"
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users manage own Nixora_chats" ON "Nixora_chats"
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users manage own Nixora_messages" ON "Nixora_messages"
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users manage own Nixora_memories" ON "Nixora_memories"
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users manage own Nixora_shared_chats" ON "Nixora_shared_chats"
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- RPC: Get or reset daily 500-token usage every 24h
CREATE OR REPLACE FUNCTION "Nixora_get_or_reset_usage"()
RETURNS "Nixora_usage"
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row "Nixora_usage";
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT * INTO v_row FROM "Nixora_usage" WHERE user_id = v_uid;

  IF NOT FOUND THEN
    INSERT INTO "Nixora_usage" (user_id, tokens_used, token_limit, images_used, last_reset_at, updated_at)
    VALUES (v_uid, 0, 500, 0, NOW(), NOW())
    RETURNING * INTO v_row;
    RETURN v_row;
  END IF;

  IF (NOW() - v_row.last_reset_at) >= INTERVAL '24 hours' THEN
    UPDATE "Nixora_usage"
    SET tokens_used = 0,
        token_limit = 500,
        images_used = 0,
        last_reset_at = NOW(),
        updated_at = NOW()
    WHERE user_id = v_uid
    RETURNING * INTO v_row;
  END IF;

  RETURN v_row;
END;
$$;

-- RPC: Unlock PIN-protected shared chat (within 24h)
CREATE OR REPLACE FUNCTION "Nixora_get_shared_chat"(p_share_id UUID, p_pin_hash TEXT)
RETURNS TABLE (id UUID, title TEXT, messages JSONB, expires_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  DELETE FROM "Nixora_shared_chats" WHERE expires_at < NOW();

  RETURN QUERY
  SELECT sc.id, sc.title, sc.messages, sc.expires_at
  FROM "Nixora_shared_chats" sc
  WHERE sc.id = p_share_id
    AND sc.pin_hash = p_pin_hash
    AND sc.expires_at >= NOW();
END;
$$;