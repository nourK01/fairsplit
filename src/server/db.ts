import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { FsError } from "./errors";

let client: SupabaseClient | null = null;

/** Server-only Supabase client using the secret key. Never import from client code. */
export function db(): SupabaseClient {
  if (client) return client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY (see .env.example).");
  }
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

/** Call a Postgres function; FS_* refusals become FsError. */
export async function rpc<T = Record<string, unknown>>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db().rpc(fn, args);
  if (error) {
    if (error.message?.startsWith("FS_")) {
      let detail: Record<string, unknown> = {};
      try {
        detail = error.details ? JSON.parse(error.details) : {};
      } catch {
        /* keep empty */
      }
      throw new FsError(error.message.slice(3), detail);
    }
    throw new Error(`${fn} failed: ${error.message}`);
  }
  return data as T;
}

/** Unwrap a supabase-js query result or throw. */
export async function must<T>(p: PromiseLike<{ data: T; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(error.message);
  return data;
}
