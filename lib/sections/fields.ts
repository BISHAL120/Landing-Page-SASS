import {
  ALIGNMENT_OPTIONS,
  BACKGROUND_OPTIONS,
  SPACING_OPTIONS,
  type FieldDescriptor,
} from "./types"

/**
 * Descriptor builders.
 *
 * Descriptors drive the editor UI; the section's zod schema does the validating.
 * They are separate because a form needs labels, grouping and repeatable rows,
 * which a validator cannot express — deriving the form by introspecting zod
 * produces a worse editor and breaks whenever a schema is refactored.
 *
 * Text fields deliberately set no minimum length. An empty heading must still
 * save and still preview, so the merchant can see what they are doing; `required`
 * is what blocks publishing, and it is checked in validate.ts.
 */

export function textField(
  name: string,
  label: string,
  options: {
    help?: string
    placeholder?: string
    required?: boolean
    maxLength?: number
  } = {}
): FieldDescriptor {
  return { name, label, kind: "text", maxLength: 200, ...options }
}

export function textareaField(
  name: string,
  label: string,
  options: {
    help?: string
    placeholder?: string
    required?: boolean
    maxLength?: number
  } = {}
): FieldDescriptor {
  return { name, label, kind: "textarea", maxLength: 2000, ...options }
}

export function urlField(
  name: string,
  label: string,
  options: { help?: string; placeholder?: string } = {}
): FieldDescriptor {
  return { name, label, kind: "url", placeholder: "#checkout", ...options }
}

export function switchField(
  name: string,
  label: string,
  options: { help?: string } = {}
): FieldDescriptor {
  return { name, label, kind: "switch", ...options }
}

export function numberField(
  name: string,
  label: string,
  options: { help?: string; min?: number; max?: number } = {}
): FieldDescriptor {
  return { name, label, kind: "number", ...options }
}

export function datetimeField(
  name: string,
  label: string,
  options: { help?: string; required?: boolean } = {}
): FieldDescriptor {
  return {
    name,
    label,
    kind: "datetime",
    ...(options.help ? { help: options.help } : {}),
    ...(options.required ? { required: true } : {}),
  }
}

export function imageField(
  name: string,
  label: string,
  options: { help?: string } = {}
): FieldDescriptor {
  return {
    name,
    label,
    kind: "image",
    help: options.help ?? "Choose one of this store's product images.",
  }
}

export function listField(
  name: string,
  label: string,
  itemFields: FieldDescriptor[],
  options: { help?: string; itemLabel?: string; maxItems?: number } = {}
): FieldDescriptor {
  return {
    name,
    label,
    kind: "list",
    itemFields,
    itemLabel: options.itemLabel ?? "Item",
    maxItems: options.maxItems ?? 12,
    ...(options.help ? { help: options.help } : {}),
  }
}

/**
 * The safe styling controls.
 *
 * Every section ends its field list with these, so the same three choices read
 * the same way wherever they appear. Sections opt in to the ones that make
 * sense for their layout.
 */
export function styleFields(options: {
  alignment?: boolean
  background?: boolean
  spacing?: boolean
}): FieldDescriptor[] {
  const fields: FieldDescriptor[] = []

  if (options.alignment) {
    fields.push({
      name: "alignment",
      label: "Alignment",
      kind: "select",
      options: ALIGNMENT_OPTIONS,
    })
  }

  if (options.background) {
    fields.push({
      name: "background",
      label: "Background",
      kind: "select",
      options: BACKGROUND_OPTIONS,
    })
  }

  if (options.spacing) {
    fields.push({
      name: "spacing",
      label: "Spacing",
      kind: "select",
      options: SPACING_OPTIONS,
    })
  }

  return fields
}
