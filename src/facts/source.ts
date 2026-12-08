import { z } from "zod";
import { FactSheetSchema, toPublic, type PublicFactSheet } from "./schema.js";

/**
 * A live source of a client's facts, such as the Webflow CMS. The rest of the
 * app only sees the validated, note-free sheet, so the source changes nothing
 * downstream. A bundled sheet is simply parsed with parseFactSheet.
 */
export interface FactSource {
  load(): Promise<PublicFactSheet>;
}

export class FactSheetError extends Error {
  override name = "FactSheetError";
}

/** Validates a sheet and strips internal notes. Throws FactSheetError. */
export function parseFactSheet(raw: unknown): PublicFactSheet {
  const result = FactSheetSchema.safeParse(raw);
  if (!result.success) {
    throw new FactSheetError(z.prettifyError(result.error));
  }
  return toPublic(result.data);
}
