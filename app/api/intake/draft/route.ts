// POST /api/intake/draft
// Requires the `citizen` role.
// Runs the Intake Agent and RAG retrieval in parallel to build a DRAFT review payload.
// IMPORTANT: Does NOT create a grievance row — the citizen must confirm first.

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { InvalidCategoryError, runIntakeAgent } from "@/lib/agents/intake";
import { requireRole } from "@/lib/auth";
import { isRateLimitError } from "@/lib/gemini";
import { findSimilarCases } from "@/lib/rag";

const RequestBodySchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, "Please enter a complaint description.")
    .max(5000, "Complaint text must be 5000 characters or fewer."),
});

export async function POST(request: NextRequest) {
  // Enforce citizen authentication/role on the server.
  const auth = await requireRole(request, ["citizen"]);
  if (!auth.ok) {
    return auth.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const parsed = RequestBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "Invalid request payload.",
      },
      { status: 400 }
    );
  }

  const { text } = parsed.data;

  try {
    const [intake, similarCases] = await Promise.all([
      runIntakeAgent(text),
      findSimilarCases(text, 5),
    ]);

    return NextResponse.json({
      draft: {
        ...intake.draft,
        category: intake.category,
        subcategory: intake.subcategory,
      },
      similar_cases: similarCases.map((item) => ({
        grievance_id: item.grievance_id,
        text: item.short_text,
        category_id: item.category_id,
        category: item.category,
        resolution_text: item.resolution_text,
        days_to_resolve: item.days_to_resolve,
        similarity: item.similarity,
      })),
      meta: {
        model: intake.model,
        saved: false,
        disclaimer:
          "AI draft fields and similar past cases are recommendations and supporting evidence only, not verified facts. Please review and confirm before submitting.",
      },
    });
  } catch (err) {
    if (err instanceof InvalidCategoryError) {
      return NextResponse.json(
        { error: "AI returned an unrecognized category. Please try again." },
        { status: 502 }
      );
    }

    if (isRateLimitError(err)) {
      return NextResponse.json(
        {
          error:
            "AI service is temporarily rate-limited. Please wait a moment and try again.",
        },
        { status: 429 }
      );
    }

    const message =
      err instanceof Error ? err.message : "Unexpected server error.";
    return NextResponse.json(
      { error: "Failed to generate intake draft.", details: message },
      { status: 500 }
    );
  }
}
