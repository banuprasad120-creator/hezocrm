/** Normalizes a Supabase URL from env (strips accidental quotes/whitespace and ensures https:// scheme). */
export function normalizeSupabaseUrl(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? "").trim().replace(/^["']|["']$/g, "").trim();
  if (!cleaned) return fallback;
  const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
  try {
    return new URL(withScheme).toString().replace(/\/$/, "");
  } catch {
    return fallback;
  }
}

/** Strips accidental surrounding quotes/whitespace from an API key read from deployment env vars. */
export function normalizeSupabaseKey(raw: string | undefined, fallback?: string): string | undefined {
  const cleaned = (raw ?? "").trim().replace(/^["']|["']$/g, "").trim();
  return cleaned || fallback;
}
