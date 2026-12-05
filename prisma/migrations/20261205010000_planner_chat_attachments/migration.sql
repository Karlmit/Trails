CREATE TABLE "planner_chat_attachments" (
  "id" UUID NOT NULL PRIMARY KEY,
  "message_id" UUID NOT NULL REFERENCES "planner_chat_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "filename" TEXT NOT NULL,
  "mime_type" TEXT NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  "position" INTEGER NOT NULL,
  "bytes" BYTEA NOT NULL,
  CONSTRAINT "planner_chat_attachments_supported_mime" CHECK ("mime_type" IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  CONSTRAINT "planner_chat_attachments_valid_size" CHECK ("size_bytes" BETWEEN 1 AND 10485760 AND "size_bytes" = octet_length("bytes"))
);
CREATE UNIQUE INDEX "planner_chat_attachments_message_id_position_key"
  ON "planner_chat_attachments" ("message_id", "position");
