import { getSectionDefinition } from "./registry"
import {
  MAX_SECTIONS,
  PAGE_SCHEMA_VERSION,
  type AnySectionDefinition,
  type FieldDescriptor,
  type SectionInstance,
} from "./types"

/**
 * Registry-aware validation of a page document.
 *
 * This is the half of validation the database cannot do: the registry is
 * compiled code, so "does this component key exist" is only answerable here.
 *
 * Two kinds of problem, with different consequences:
 *
 * - `structural` — the instance is malformed, or names a section this build does
 *   not have. It cannot be rendered at all, so it is dropped from `renderable`.
 * - `content` — the section is real but its values are wrong or a required field
 *   is empty. It still renders (with the broken parts defaulted) so the merchant
 *   can see and fix it, but it blocks publishing.
 *
 * Both are reported with the same shape, so the editor can list them together.
 */

export type ValidationIssue = {
  instanceId: string
  severity: "structural" | "content"
  message: string
  /** Dotted path within the section's props, e.g. `items[0].title`. */
  field?: string
}

export type ResolvedSection = {
  instanceId: string
  definition: AnySectionDefinition
  props: unknown
}

export type ValidationResult = {
  /** Sections safe to hand to a component, in document order. */
  renderable: ResolvedSection[]
  issues: ValidationIssue[]
  /** True when nothing is blocking a publish. */
  publishable: boolean
}

/**
 * Formats a field path the way both the validator and the editor name it:
 * `items[0].title`.
 *
 * Shared so a message the validator attaches to a path can be looked up by the
 * editor, which builds the same path while walking the form. Two independent
 * implementations of this would drift and the errors would silently stop
 * appearing next to their fields.
 */
export function formatFieldPath(path: (string | number)[]): string {
  return path.reduce<string>((accumulator, segment) => {
    if (typeof segment === "number") {
      return `${accumulator}[${segment}]`
    }

    return accumulator ? `${accumulator}.${segment}` : segment
  }, "")
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isBlank(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === "string") return value.trim() === ""
  if (Array.isArray(value)) return value.length === 0
  return false
}

/**
 * Walks the descriptors for `required` fields that are empty.
 *
 * Checked against descriptors rather than the zod schema because the schemas
 * accept empty strings on purpose: a merchant clearing a heading mid-edit must
 * not have the draft rejected or the preview blanked. "Required" is a publishing
 * rule, and this is where it is applied.
 */
function collectRequiredIssues(
  definition: AnySectionDefinition,
  props: Record<string, unknown>,
  instanceId: string
): ValidationIssue[] {
  const issues: ValidationIssue[] = []

  function walk(
    fields: FieldDescriptor[],
    values: Record<string, unknown>,
    path: (string | number)[]
  ) {
    for (const field of fields) {
      const value = values?.[field.name]
      const fieldPath = [...path, field.name]

      if (field.required && isBlank(value)) {
        issues.push({
          instanceId,
          severity: "content",
          message: `${field.label} is required`,
          field: formatFieldPath(fieldPath),
        })
        continue
      }

      if (field.kind === "list" && field.itemFields && Array.isArray(value)) {
        value.forEach((item, index) => {
          if (isPlainObject(item)) {
            walk(field.itemFields!, item, [...fieldPath, index])
          }
        })
      }
    }
  }

  walk(definition.fields, props, [])

  return issues
}

/**
 * Produces props the component can trust.
 *
 * If the stored props do not satisfy the schema — most likely because a schema
 * tightened after a draft was written — the broken values are replaced with the
 * definition's defaults rather than dropping the whole section. The section
 * still renders and the issue is reported.
 */
function resolveProps(
  definition: AnySectionDefinition,
  raw: unknown
): { props: unknown; issues: ValidationIssue[] } {
  const parsed = definition.schema.safeParse(raw)

  if (parsed.success) {
    return { props: parsed.data, issues: [] }
  }

  const merged = {
    ...(definition.defaults as Record<string, unknown>),
    ...(isPlainObject(raw) ? raw : {}),
  }
  const retry = definition.schema.safeParse(merged)

  const issues = parsed.error.issues.map((issue) => ({
    instanceId: "",
    severity: "content" as const,
    message: issue.message,
    // zod types a path as PropertyKey[] because an object key can be a symbol.
    // A form field cannot be, so symbols are dropped rather than stringified
    // into a path that nothing would ever match.
    field: formatFieldPath(
      issue.path.filter(
        (segment): segment is string | number => typeof segment !== "symbol"
      )
    ),
  }))

  return {
    props: retry.success ? retry.data : definition.defaults,
    issues,
  }
}

function resolveInstance(instance: unknown): {
  section: ResolvedSection | null
  issues: ValidationIssue[]
} {
  if (!isPlainObject(instance)) {
    return {
      section: null,
      issues: [
        {
          instanceId: "unknown",
          severity: "structural",
          message: "A section in this page is not a valid object",
        },
      ],
    }
  }

  const instanceId =
    typeof instance.instanceId === "string" && instance.instanceId.length > 0
      ? instance.instanceId
      : "unknown"

  const { component, variant, version } = instance as Partial<SectionInstance>

  if (
    typeof component !== "string" ||
    typeof variant !== "string" ||
    typeof version !== "number"
  ) {
    return {
      section: null,
      issues: [
        {
          instanceId,
          severity: "structural",
          message: "A section is missing its component, variant or version",
        },
      ],
    }
  }

  const definition = getSectionDefinition(component, variant, version)

  if (!definition) {
    return {
      section: null,
      issues: [
        {
          instanceId,
          severity: "structural",
          message: `The section "${component}/${variant}" is not available and was skipped`,
        },
      ],
    }
  }

  const { props, issues: propIssues } = resolveProps(definition, instance.props)

  const issues = [
    ...propIssues.map((issue) => ({ ...issue, instanceId })),
    ...collectRequiredIssues(
      definition,
      isPlainObject(props) ? props : {},
      instanceId
    ),
  ]

  return {
    section: { instanceId, definition, props },
    issues,
  }
}

/**
 * Validates a stored document.
 *
 * Never throws. A document that cannot be understood produces an empty
 * `renderable` list and an issue, which is what lets the storefront serve a page
 * that outlived the section it referenced instead of returning an error.
 */
export function validateDocument(document: unknown): ValidationResult {
  const issues: ValidationIssue[] = []
  const renderable: ResolvedSection[] = []

  if (!isPlainObject(document)) {
    return {
      renderable: [],
      issues: [
        {
          instanceId: "document",
          severity: "structural",
          message: "The page document is not a valid object",
        },
      ],
      publishable: false,
    }
  }

  const schemaVersion = document.schemaVersion

  if (
    typeof schemaVersion === "number" &&
    schemaVersion > PAGE_SCHEMA_VERSION
  ) {
    issues.push({
      instanceId: "document",
      severity: "structural",
      message:
        "This page was written by a newer version of the editor and cannot be rendered",
    })
  }

  const sections = Array.isArray(document.sections) ? document.sections : []

  if (sections.length > MAX_SECTIONS) {
    issues.push({
      instanceId: "document",
      severity: "content",
      message: `A page can hold at most ${MAX_SECTIONS} sections`,
    })
  }

  for (const instance of sections) {
    const resolved = resolveInstance(instance)

    if (resolved.section) {
      renderable.push(resolved.section)
    }

    issues.push(...resolved.issues)
  }

  if (sections.length === 0) {
    issues.push({
      instanceId: "document",
      severity: "content",
      message: "Add at least one section before publishing",
    })
  }

  // An empty document reports "add a section", which would read as noise next to
  // no other problems on a page that is deliberately blank.
  return {
    renderable,
    issues,
    publishable: issues.length === 0,
  }
}

/** The subset of validation the storefront needs: what can be rendered. */
export function renderableSections(document: unknown): ResolvedSection[] {
  return validateDocument(document).renderable
}
