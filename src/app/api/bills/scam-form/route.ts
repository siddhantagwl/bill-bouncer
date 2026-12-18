/**
 * GET /api/bills/scam-form: the pre-filled "Try to scam it" form fields.
 */
import { connection } from "next/server";
import { defaultScamFormFields } from "@/lib/seed/render";
import { jsonResponse } from "@/lib/ui/route-support";

export async function GET(): Promise<Response> {
  // Rendered per request: the defaults come from the seed module, not from the build.
  await connection();
  return jsonResponse({ fields: defaultScamFormFields() });
}
