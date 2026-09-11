/**
 * Section registry checks.
 *
 * Pure — no database, no network, no JSX runtime. Everything here is about the
 * registry's internal consistency, which is where this feature is most likely to
 * break quietly: a section that is offered in the editor but renders nothing, or
 * one whose defaults do not satisfy its own validator.
 *
 *   pnpm test:sections
 */
import { createChecker } from "../helpers/env.ts"
import {
  SECTION_DEFINITIONS,
  getSectionDefinition,
  listSections,
} from "../../lib/sections/registry.ts"
import { RENDERER_KEYS } from "../../lib/sections/renderer-keys.ts"
import { createStarterDocument } from "../../lib/sections/starter.ts"
import { validateDocument } from "../../lib/sections/validate.ts"
import { sectionKey, type FieldDescriptor } from "../../lib/sections/types.ts"

const { check, finish } = createChecker()

/** Every descriptor in a field list, including nested list item fields. */
function allFields(fields: FieldDescriptor[]): FieldDescriptor[] {
  return fields.flatMap((field) => [
    field,
    ...(field.itemFields ? allFields(field.itemFields) : []),
  ])
}

/** The top-level object shape of a definition's schema, when it has one. */
function topLevelShape(definition: {
  schema: unknown
}): Record<string, unknown> | undefined {
  const shape = (definition.schema as { shape?: unknown }).shape
  return typeof shape === "object" && shape !== null
    ? (shape as Record<string, unknown>)
    : undefined
}

/** The element type of a zod array, across the shapes zod may expose it in. */
function arrayElement(node: unknown): unknown {
  if (typeof node !== "object" || node === null) return undefined

  const direct = (node as { element?: unknown }).element
  if (direct !== undefined) return direct

  return (node as { _def?: { element?: unknown } })._def?.element
}

/**
 * Field names that do not exist in the schema they would write to.
 *
 * Recurses into list fields, so a required prop inside a repeatable row is
 * checked against that row's element schema rather than the top level — the
 * distinction the first version of this test got wrong.
 */
function missingProps(
  shape: Record<string, unknown>,
  fields: FieldDescriptor[],
  path = ""
): string[] {
  const missing: string[] = []

  for (const field of fields) {
    const node = shape[field.name]

    if (node === undefined) {
      missing.push(`${path}${field.name}`)
      continue
    }

    if (field.kind === "list" && field.itemFields) {
      const elementShape = topLevelShape({ schema: arrayElement(node) })

      if (elementShape) {
        missing.push(
          ...missingProps(
            elementShape,
            field.itemFields,
            `${path}${field.name}[].`
          )
        )
      }
    }
  }

  return missing
}

console.log("Section registry test\n")

// ---------------------------------------------------------------------------
// Uniqueness
// ---------------------------------------------------------------------------

const keys = SECTION_DEFINITIONS.map((definition) =>
  sectionKey(definition.component, definition.variant, definition.version)
)

check(
  "every section variant has a unique key",
  new Set(keys).size === keys.length,
  keys.filter((key, index) => keys.indexOf(key) !== index)
)

check(
  "no section variant is declared twice",
  SECTION_DEFINITIONS.length === new Set(SECTION_DEFINITIONS).size
)

// ---------------------------------------------------------------------------
// Registry and renderers agree
// ---------------------------------------------------------------------------
// The failure this catches: a section offered in the editor that silently
// renders nothing on the storefront, or a component left behind after its
// definition was removed.

const registryKeySet = new Set(keys)
const rendererKeySet = new Set<string>(RENDERER_KEYS)

check(
  "every registry entry has a renderer",
  keys.every((key) => rendererKeySet.has(key)),
  keys.filter((key) => !rendererKeySet.has(key))
)

check(
  "every renderer has a registry entry",
  RENDERER_KEYS.every((key) => registryKeySet.has(key)),
  RENDERER_KEYS.filter((key) => !registryKeySet.has(key))
)

// ---------------------------------------------------------------------------
// Definition shape
// ---------------------------------------------------------------------------

for (const definition of SECTION_DEFINITIONS) {
  const key = sectionKey(
    definition.component,
    definition.variant,
    definition.version
  )

  check(
    `${key} declares a name and description`,
    definition.name.trim().length > 0 &&
      definition.description.trim().length > 0
  )

  check(
    `${key} has a positive integer version`,
    Number.isInteger(definition.version) && definition.version >= 1
  )

  // Defaults must satisfy the section's own validator. Without this, inserting a
  // section could immediately produce content its own schema rejects, and the
  // merchant would be told off for something they did not do.
  const defaults = definition.schema.safeParse(definition.defaults)

  check(
    `${key} defaults satisfy its own schema`,
    defaults.success,
    defaults.success ? undefined : defaults.error.issues
  )

  check(`${key} declares editable fields`, definition.fields.length > 0)

  // A descriptor naming a prop that does not exist renders a control that
  // silently writes nothing, because the schema strips unknown keys.
  const shape = topLevelShape(definition)
  const unknownFields = shape ? missingProps(shape, definition.fields) : []

  if (shape) {
    check(
      `${key} field descriptors all name real props`,
      unknownFields.length === 0,
      unknownFields
    )
  }

  // List fields must describe their rows, or the editor has nothing to render
  // for each entry.
  const listsWithoutItems = allFields(definition.fields).filter(
    (field) =>
      field.kind === "list" &&
      (!field.itemFields || field.itemFields.length === 0)
  )

  check(
    `${key} list fields declare their item fields`,
    listsWithoutItems.length === 0,
    listsWithoutItems.map((field) => field.name)
  )

  // Selects need options for the same reason.
  const selectsWithoutOptions = allFields(definition.fields).filter(
    (field) =>
      field.kind === "select" && (!field.options || field.options.length === 0)
  )

  check(
    `${key} select fields declare their options`,
    selectsWithoutOptions.length === 0,
    selectsWithoutOptions.map((field) => field.name)
  )

  // A required field that is not in the schema can never be filled in, which
  // would make a page using this section permanently unpublishable.
  if (shape) {
    const unsatisfiable = missingProps(
      shape,
      definition.fields.filter((field) => field.required)
    )

    check(
      `${key} required fields exist in the schema`,
      unsatisfiable.length === 0,
      unsatisfiable
    )
  }

  // Safe styling: sections expose closed choices, never freeform values.
  const styling = definition.fields.filter((field) =>
    ["alignment", "background", "spacing"].includes(field.name)
  )

  check(
    `${key} styling fields are closed enums`,
    styling.every(
      (field) => field.kind === "select" && (field.options?.length ?? 0) > 0
    ),
    styling.map((field) => field.name)
  )
}

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

check(
  "lookup finds a real variant",
  getSectionDefinition("hero", "split", 1) !== null
)

// The case the renderer depends on: a published page may name a variant this
// build does not have, and that has to be a null rather than a throw.
check(
  "lookup returns null for an unknown component",
  getSectionDefinition("nope", "split", 1) === null
)

check(
  "lookup returns null for an unknown variant",
  getSectionDefinition("hero", "nope", 1) === null
)

check(
  "lookup returns null for an unknown version",
  getSectionDefinition("hero", "split", 99) === null
)

check(
  "only published sections are offered",
  listSections().every((definition) => definition.status === "PUBLISHED")
)

// ---------------------------------------------------------------------------
// Document validation
// ---------------------------------------------------------------------------

const starter = createStarterDocument()
const starterResult = validateDocument(starter)

check(
  "the starter template is publishable",
  starterResult.publishable,
  starterResult.issues
)

check(
  "the starter template renders every section it contains",
  starterResult.renderable.length === starter.sections.length,
  {
    sections: starter.sections.length,
    renderable: starterResult.renderable.length,
  }
)

check(
  "the starter template covers a complete page",
  starter.sections.length >= 5,
  starter.sections.length
)

check(
  "an empty document is not publishable",
  validateDocument({ schemaVersion: 1, sections: [] }).publishable === false
)

check(
  "garbage is not publishable",
  validateDocument({ schemaVersion: 1, sections: [{ nope: true }] })
    .publishable === false
)

check(
  "a non-object document does not throw",
  validateDocument("not a document").publishable === false
)

check(
  "a document from a newer schema version is not publishable",
  validateDocument({ schemaVersion: 99, sections: [] }).publishable === false
)

// The renderer's contract: an unknown section is dropped, never rendered, and
// the sections around it still work.
const mixedResult = validateDocument({
  schemaVersion: 1,
  sections: [
    {
      instanceId: "a",
      component: "hero",
      variant: "split",
      version: 1,
      props: starter.sections[0]!.props,
    },
    {
      instanceId: "b",
      component: "not-real",
      variant: "nope",
      version: 1,
      props: {},
    },
  ],
})

check(
  "an unknown section is skipped and the rest still render",
  mixedResult.renderable.length === 1 &&
    mixedResult.renderable[0]!.instanceId === "a"
)

check(
  "an unknown section is reported as structural",
  mixedResult.issues.some(
    (issue) => issue.severity === "structural" && issue.instanceId === "b"
  ),
  mixedResult.issues
)

// A section whose props are the wrong type must still render something rather
// than crash the page.
const badProps = validateDocument({
  schemaVersion: 1,
  sections: [
    {
      instanceId: "a",
      component: "hero",
      variant: "split",
      version: 1,
      props: { heading: 12345, background: "chartreuse" },
    },
  ],
})

check(
  "a section with invalid props still renders with safe values",
  badProps.renderable.length === 1 && !badProps.publishable,
  { renderable: badProps.renderable.length, publishable: badProps.publishable }
)

// Required fields gate publishing but must not stop a draft from rendering.
const emptyHeading = validateDocument({
  schemaVersion: 1,
  sections: [
    {
      instanceId: "a",
      component: "hero",
      variant: "split",
      version: 1,
      props: { ...starter.sections[0]!.props, heading: "" },
    },
  ],
})

check(
  "an empty required field blocks publishing but still renders",
  emptyHeading.renderable.length === 1 && !emptyHeading.publishable,
  {
    renderable: emptyHeading.renderable.length,
    publishable: emptyHeading.publishable,
  }
)

console.log()
finish("section registry")
