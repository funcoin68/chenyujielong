-- CYJ-101: Clean Han-containing CC-CEDICT glosses in the Word Factory word
-- bank and enforce English-only meanings at the database layer.
--
-- The original seed (20261213000001_word_factory_seed.sql) is already applied
-- and must never be edited in place (CLAUDE.md). Each UPDATE below is guarded
-- by `AND "meaning" = ...` so already-English rows (and any row edited since
-- the seed) remain untouched, making this migration idempotent.
-- Applied by stage 9b via `supabase db push --remote=<ref> --password --yes`.

UPDATE "public"."word_factory_words" SET "meaning" = 'fun; enjoyable (erhua variant)' WHERE "word" = '好玩儿' AND "meaning" = 'erhua variant of 好玩';
UPDATE "public"."word_factory_words" SET "meaning" = 'noodles (erhua variant)' WHERE "word" = '面条儿' AND "meaning" = 'erhua variant of 麵條|面条';
UPDATE "public"."word_factory_words" SET "meaning" = 'boy (erhua variant)' WHERE "word" = '男孩儿' AND "meaning" = 'erhua form of 男孩';
UPDATE "public"."word_factory_words" SET "meaning" = 'girl (erhua variant)' WHERE "word" = '女孩儿' AND "meaning" = 'erhua form of 女孩';
UPDATE "public"."word_factory_words" SET "meaning" = 'child; kid (erhua variant)' WHERE "word" = '小孩儿' AND "meaning" = 'erhua variant of 小孩';
UPDATE "public"."word_factory_words" SET "meaning" = 'together; with; at the same time (erhua variant)' WHERE "word" = '一块儿' AND "meaning" = 'erhua variant of 一塊|一块';
UPDATE "public"."word_factory_words" SET "meaning" = 'once; briefly (erhua variant)' WHERE "word" = '一下儿' AND "meaning" = 'erhua form of 一下';
UPDATE "public"."word_factory_words" SET "meaning" = 'a little; a bit (erhua variant)' WHERE "word" = '一点儿' AND "meaning" = 'erhua variant of 一點|一点';
UPDATE "public"."word_factory_words" SET "meaning" = 'here; this place (variant)' WHERE "word" = '这里' AND "meaning" = 'variant of 這裡|这里';
UPDATE "public"."word_factory_words" SET "meaning" = 'for example; such as' WHERE "word" = '比如' AND "meaning" = 'see 比如縣|比如县';
UPDATE "public"."word_factory_words" SET "meaning" = 'to work; to do manual labor (erhua variant)' WHERE "word" = '干活儿' AND "meaning" = 'erhua variant of 幹活|干活';
UPDATE "public"."word_factory_words" SET "meaning" = 'quickly; hurry up (erhua variant)' WHERE "word" = '快点儿' AND "meaning" = 'erhua variant of 快點|快点';
UPDATE "public"."word_factory_words" SET "meaning" = 'safe and sound; peaceful' WHERE "word" = '平安' AND "meaning" = 'see 平安區|平安区';
UPDATE "public"."word_factory_words" SET "meaning" = 'repeatedly; over and over' WHERE "word" = '反复' AND "meaning" = 'variant of 反覆|反复';
UPDATE "public"."word_factory_words" SET "meaning" = 'what for?; why?' WHERE "word" = '干吗' AND "meaning" = 'variant of 幹嘛|干嘛';
UPDATE "public"."word_factory_words" SET "meaning" = 'to announce; to publish' WHERE "word" = '公布' AND "meaning" = 'variant of 公布';
UPDATE "public"."word_factory_words" SET "meaning" = 'to record; a record' WHERE "word" = '纪录' AND "meaning" = 'variant of 記錄|记录';

-- Fail loudly (rule 12) if any Han characters remain in the word bank.
-- Range covers BMP (Ext-A, Unified, Compatibility) + astral CJK (U+20000–U+2FA1F),
-- mirroring HAN_RE in src/lib/wordfactory/englishMeaning.ts.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "public"."word_factory_words" WHERE "meaning" ~ '[㐀-䶿一-鿿豈-﫿𠀀-㓟]'
  ) THEN
    RAISE EXCEPTION 'word_factory_words cleanup incomplete: Han characters remain in meaning';
  END IF;
END $$;

ALTER TABLE "public"."word_factory_words"
  ADD CONSTRAINT "word_factory_words_meaning_no_han_check"
  CHECK ("meaning" !~ '[㐀-䶿一-鿿豈-﫿𠀀-㓟]');
