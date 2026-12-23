-- CreateIndex
CREATE INDEX IF NOT EXISTS "Article_authorId_idx" ON "Article"("authorId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Article_createdAt_idx" ON "Article"("createdAt");
