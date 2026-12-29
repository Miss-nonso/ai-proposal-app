"use client";

import { createBrowserClient } from "@supabase/ssr";
import { publicSupabaseEnv } from "./public-env";

let client: ReturnType<typeof createBrowserClient> | null = null;

/**
 * Browser client. Used only to upload a file to a one-time signed URL that the
 * server issued after checking permission. All reads and writes of data go
 * through server actions.
 */
export function browserSupabase() {
  if (!client) {
    const { url, anonKey } = publicSupabaseEnv();
    client = createBrowserClient(url, anonKey);
  }
  return client;
}
