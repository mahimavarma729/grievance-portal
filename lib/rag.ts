// Server-only RAG retrieval helper.
// Embeds a complaint text and calls the Postgres function match_history(query_embedding, match_count).
// Retrieved cases are SUPPORTING EVIDENCE only, never verified facts.

import {
  DEFAULT_EMBEDDING_DIMENSIONS,
  embedText,
  toPgVector,
} from "@/lib/gemini";
import { getSupabaseServer } from "@/lib/supabaseServer";

if (typeof window !== "undefined") {
  throw new Error("lib/rag.ts is server-only and must not run in the browser.");
}

interface MatchHistoryRow {
  grievance_id: string;
  complaint_text: string;
  category_id: string | null;
  department_id: string | null;
  resolution_text: string | null;
  status: string | null;
  days_to_resolve: number | null;
  similarity: number | null;
}

export interface SimilarCase {
  grievance_id: string;
  complaint_text: string;
  short_text: string;
  category_id: string | null;
  category: string | null;
  department_id: string | null;
  resolution_text: string | null;
  status: string | null;
  days_to_resolve: number | null;
  similarity: number;
}

export function shortenComplaintText(text: string, maxLength = 180): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLength - 3).trimEnd()}...`;
}

/**
 * Embeds the given complaint and returns the top similar past cases from grievance_history.
 */
export async function findSimilarCases(
  complaintText: string,
  matchCount = 5
): Promise<SimilarCase[]> {
  const trimmed = complaintText.trim();
  if (!trimmed) {
    return [];
  }

  const safeMatchCount = Math.max(1, Math.min(20, Math.floor(matchCount)));

  const embedding = await embedText(trimmed, {
    outputDimensionality: DEFAULT_EMBEDDING_DIMENSIONS,
  });

  const supabase = getSupabaseServer();
  const { data, error } = await supabase.rpc("match_history", {
    query_embedding: toPgVector(embedding),
    match_count: safeMatchCount,
  });

  if (error) {
    throw new Error(`match_history RPC failed: ${error.message}`);
  }

  const rows = (data ?? []) as MatchHistoryRow[];
  if (rows.length === 0) {
    return [];
  }

  // Enrich with category labels from the categories table (never hard-coded).
  const categoryIds = Array.from(
    new Set(
      rows
        .map((row) => row.category_id)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    )
  );

  const categoryNameMap = new Map<string, string>();
  if (categoryIds.length > 0) {
    const { data: categories, error: catError } = await supabase
      .from("categories")
      .select("category_id, category")
      .in("category_id", categoryIds);

    if (catError) {
      throw new Error(`Failed to load category names: ${catError.message}`);
    }

    for (const cat of categories ?? []) {
      categoryNameMap.set(cat.category_id, cat.category);
    }
  }

  return rows.map((row) => {
    const rawSimilarity =
      typeof row.similarity === "number" && Number.isFinite(row.similarity)
        ? row.similarity
        : 0;

    return {
      grievance_id: row.grievance_id,
      complaint_text: row.complaint_text,
      short_text: shortenComplaintText(row.complaint_text),
      category_id: row.category_id,
      category: row.category_id
        ? (categoryNameMap.get(row.category_id) ?? null)
        : null,
      department_id: row.department_id,
      resolution_text: row.resolution_text,
      status: row.status,
      days_to_resolve:
        typeof row.days_to_resolve === "number" ? row.days_to_resolve : null,
      similarity: Number(rawSimilarity.toFixed(4)),
    };
  });
}
