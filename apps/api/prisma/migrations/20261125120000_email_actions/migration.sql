ALTER TABLE "Email"
  ADD COLUMN "isStarred" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "archivedAt" TIMESTAMP(3),
  ADD COLUMN "deletedAt" TIMESTAMP(3);

CREATE INDEX "Email_userId_archivedAt_idx" ON "Email"("userId", "archivedAt");
CREATE INDEX "Email_userId_deletedAt_idx" ON "Email"("userId", "deletedAt");
