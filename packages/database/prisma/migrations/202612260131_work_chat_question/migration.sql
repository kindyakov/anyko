ALTER TABLE "WorkChatTurn"
ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'edit',
ADD COLUMN "citations" JSONB;

ALTER TABLE "WorkChatTurn"
ADD CONSTRAINT "WorkChatTurn_mode_check" CHECK ("mode" IN ('question', 'edit'));
