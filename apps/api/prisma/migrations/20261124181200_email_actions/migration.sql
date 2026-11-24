-- These indexes may not exist in a clean migration history. Keep the cleanup
-- safe for both fresh shadow databases and databases with the old indexes.
DROP INDEX IF EXISTS "Email_userId_archivedAt_idx";
DROP INDEX IF EXISTS "Email_userId_deletedAt_idx";
