CREATE TABLE IF NOT EXISTS campaigns (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('gm', 'player')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS actors (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  owner_id    UUID REFERENCES users(id) ON DELETE SET NULL,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('pc', 'npc', 'monster')),
  is_hidden   BOOLEAN NOT NULL DEFAULT false,
  data        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS scenes (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id    UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  width_cells    INT NOT NULL CHECK (width_cells > 0),
  height_cells   INT NOT NULL CHECK (height_cells > 0),
  grid_px        INT NOT NULL DEFAULT 70 CHECK (grid_px > 0),
  background_url TEXT,
  fog_data       JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active      BOOLEAN NOT NULL DEFAULT false,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- HP храним на токене, чтобы несколько гоблинов могли ссылаться на один шаблон actor
CREATE TABLE IF NOT EXISTS tokens (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scene_id   UUID NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  actor_id   UUID REFERENCES actors(id) ON DELETE SET NULL,
  name       TEXT NOT NULL,
  x          INT NOT NULL DEFAULT 0,
  y          INT NOT NULL DEFAULT 0,
  size_cells INT NOT NULL DEFAULT 1 CHECK (size_cells BETWEEN 1 AND 4),
  hp_current INT,
  hp_max     INT,
  hp_temp    INT NOT NULL DEFAULT 0,
  is_hidden  BOOLEAN NOT NULL DEFAULT false,
  conditions JSONB NOT NULL DEFAULT '[]'::jsonb,
  color      TEXT NOT NULL DEFAULT '#4ade80',
  image_url  TEXT
);

CREATE TABLE IF NOT EXISTS combat_log (
  id          BIGSERIAL PRIMARY KEY,
  campaign_id UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  scene_id    UUID REFERENCES scenes(id) ON DELETE SET NULL,
  user_id     UUID REFERENCES users(id) ON DELETE SET NULL,
  event_type  TEXT NOT NULL,
  is_secret   BOOLEAN NOT NULL DEFAULT false,
  payload     JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Один активный бой на кампанию (UNIQUE), поэтому его легко искать и создавать через ON CONFLICT
CREATE TABLE IF NOT EXISTS combats (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id         UUID NOT NULL UNIQUE REFERENCES campaigns(id) ON DELETE CASCADE,
  round               INT NOT NULL DEFAULT 1 CHECK (round >= 1),
  -- Храним UUID активного участника, а не индекс в массиве:
  -- если в середину боя добавить или удалить врага, ход не собьётся на соседа
  active_combatant_id UUID,
  is_active           BOOLEAN NOT NULL DEFAULT false,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS combatants (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  combat_id   UUID NOT NULL REFERENCES combats(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('pc', 'npc', 'monster')),
  initiative  INT NOT NULL DEFAULT 0,
  hp_current  INT NOT NULL DEFAULT 10 CHECK (hp_current >= 0),
  hp_max      INT NOT NULL DEFAULT 10 CHECK (hp_max >= 1),
  hp_temp     INT NOT NULL DEFAULT 0 CHECK (hp_temp >= 0),
  ac          INT,
  is_hidden   BOOLEAN NOT NULL DEFAULT false,
  -- Список активных состояний строками (например: ["Отравлен", "Концентрация"])
  conditions  JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_actors_campaign ON actors (campaign_id);
CREATE INDEX IF NOT EXISTS idx_tokens_scene ON tokens (scene_id);
CREATE INDEX IF NOT EXISTS idx_log_campaign_created ON combat_log (campaign_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_combatants_combat ON combatants (combat_id);

-- Привязка токена на карте к участнику трекера боя (ON DELETE SET NULL снимет привязку при очистке/удалении из боя)
ALTER TABLE tokens
  ADD COLUMN IF NOT EXISTS combatant_id UUID REFERENCES combatants(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_tokens_combatant ON tokens (combatant_id);

-- Связь участника боя с листом персонажа/шаблоном (для живой синхронизации)
ALTER TABLE combatants
  ADD COLUMN IF NOT EXISTS actor_id UUID REFERENCES actors(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_combatants_actor ON combatants (actor_id);

-- Стек Undo трекера боя (снимок раунда, участников, привязок и состояния токенов)
CREATE TABLE IF NOT EXISTS combat_undo (
  id          BIGSERIAL PRIMARY KEY,
  campaign_id UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  label       TEXT NOT NULL,
  snapshot    JSONB NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_combat_undo_campaign ON combat_undo (campaign_id, id DESC);