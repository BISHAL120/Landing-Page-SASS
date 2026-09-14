import { z } from "zod"

/**
 * Workspace validation.
 *
 * The slug regex mirrors the `workspaces_slug_format` check constraint in
 * migration 0002 exactly. If these drift, the user gets a raw Postgres error
 * instead of a field message, so they are kept deliberately identical.
 */
export const workspaceSlugSchema = z
  .string()
  .min(3, "Web address must be at least 3 characters")
  .max(40, "Web address must be 40 characters or fewer")
  .regex(
    /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/,
    "Use lowercase letters, numbers and hyphens; start and end with a letter or number"
  )

/**
 * A plan key, checked for shape rather than against a list.
 *
 * The catalogue lives in the database and an operator can add a plan from the
 * panel, so a list here would be a second source of truth that silently refuses
 * a plan the platform is actually selling. An unknown key is rejected by the
 * database, which knows which plans are published.
 *
 * Required rather than defaulted: a zod default makes the *input* optional and
 * the output required, which the resolver typing for the form cannot express.
 * The form supplies both, and it is the only caller.
 */
const planKeySchema = z
  .string()
  .trim()
  .regex(/^[A-Z][A-Z0-9_]{0,39}$/, "Unknown plan")

export const billingIntervalSchema = z.enum(["MONTHLY", "YEARLY"])

export const createWorkspaceSchema = z.object({
  name: z
    .string()
    .min(2, "Workspace name must be at least 2 characters")
    .max(80, "Workspace name must be 80 characters or fewer"),
  slug: workspaceSlugSchema,
  /** The plan the workspace is created on. FREE unless chosen. */
  planKey: planKeySchema,
  interval: billingIntervalSchema,
})

export type CreateWorkspaceValues = z.infer<typeof createWorkspaceSchema>

/**
 * Turns a workspace name into a slug suggestion.
 *
 * Accents are stripped rather than dropped so "Café Noir" becomes "cafe-noir"
 * instead of "caf-noir".
 */
export function suggestSlug(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "")

  if (slug.length >= 3) {
    return slug
  }

  // A name with nothing transliterable in it — "日本語", or a name made of
  // symbols — reduced to "" or a couple of characters, which the schema above
  // rejects. Suggesting a slug that fails its own validation shows the person an
  // error they did not cause.
  return slug.length > 0 ? `workspace-${slug}` : "workspace"
}
