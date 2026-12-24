// Server-only Supabase client.
// IMPORTANT: Never import this file from a Client Component ("use client").
// It uses SUPABASE_SECRET_KEY, which bypasses Row Level Security (RLS)
// and must stay strictly on the server.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Extra safety check in case this file is accidentally imported in browser code.
if (typeof window !== "undefined") {
  throw new Error(
    "lib/supabaseServer.ts is server-only and must not run in the browser."
  );
}

// Reuse one client instance across requests in the same server process.
let cachedClient: SupabaseClient | null = null;

/**
 * Returns a Supabase client authenticated with SUPABASE_SECRET_KEY.
 * Reads environment variables from .env.local at request time (not build time).
 */
export function getSupabaseServer(): SupabaseClient {
  if (cachedClient) {
    return cachedClient;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL in environment.");
  }

  if (!supabaseSecretKey) {
    throw new Error("Missing SUPABASE_SECRET_KEY in environment.");
  }

  cachedClient = createClient(supabaseUrl, supabaseSecretKey, {
    auth: {
      // Server API routes do not keep a browser login session.
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  return cachedClient;
}
