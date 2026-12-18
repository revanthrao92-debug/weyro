-- Provider feed (packages/database/src/geo.ts getProviderFeedQuery): rows come out of this index
-- already in feed order (urgency DESC, createdAt DESC, id DESC, read backwards), so the LIMIT stops
-- early instead of sorting every open request. Partial: only rows the feed can ever show.
-- Hand-written (Prisma can't model partial indexes); keep it out of schema.prisma.
CREATE INDEX "service_requests_feed_order_idx"
  ON "service_requests" ("urgency", "createdAt", "id")
  WHERE "status" IN ('OPEN', 'QUOTES_RECEIVED') AND "isBroadcast" = true AND "deletedAt" IS NULL;
