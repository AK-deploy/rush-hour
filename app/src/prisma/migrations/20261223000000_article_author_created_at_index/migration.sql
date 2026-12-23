-- CreateIndex
CREATE INDEX IF NOT EXISTS "Article_authorId_createdAt_idx" ON "Article"("authorId", "createdAt");
