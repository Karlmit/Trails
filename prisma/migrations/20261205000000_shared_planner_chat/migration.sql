CREATE TYPE "planner_chat_role" AS ENUM ('USER', 'ASSISTANT', 'CHANGE');
CREATE TYPE "planner_chat_status" AS ENUM ('PENDING', 'APPLYING', 'APPLIED', 'DISMISSED', 'FAILED');

CREATE TABLE "planner_chat_messages" (
  "id" UUID NOT NULL PRIMARY KEY,
  "trip_id" UUID NOT NULL REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "author_id" UUID REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "role" "planner_chat_role" NOT NULL,
  "body" TEXT NOT NULL,
  "action" JSONB,
  "status" "planner_chat_status",
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "planner_chat_messages_trip_id_created_at_id_idx" ON "planner_chat_messages"("trip_id", "created_at", "id");
