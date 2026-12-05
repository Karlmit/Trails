CREATE TABLE "trip_google_calendar_connections" (
    "trip_id" UUID NOT NULL,
    "connected_by_id" UUID NOT NULL,
    "encrypted_refresh_token" TEXT NOT NULL,
    "calendar_id" TEXT,
    "calendar_name" TEXT,
    "calendar_time_zone" TEXT,

    CONSTRAINT "trip_google_calendar_connections_pkey" PRIMARY KEY ("trip_id"),
    CONSTRAINT "trip_google_calendar_connections_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "trip_google_calendar_connections_connected_by_id_fkey" FOREIGN KEY ("connected_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "trip_google_calendar_connections_connected_by_id_idx" ON "trip_google_calendar_connections"("connected_by_id");
