CREATE TYPE "planner_credential_kind" AS ENUM ('CODE', 'ACCESS', 'REFRESH');

CREATE TABLE "planner_credentials" (
    "hash" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "grant_id" UUID NOT NULL,
    "kind" "planner_credential_kind" NOT NULL,
    "scope" TEXT NOT NULL,
    "challenge" TEXT,
    "used_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "planner_credentials_pkey" PRIMARY KEY ("hash"),
    CONSTRAINT "planner_credentials_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "planner_credentials_user_id_expires_at_idx" ON "planner_credentials"("user_id", "expires_at");
CREATE INDEX "planner_credentials_grant_id_idx" ON "planner_credentials"("grant_id");
