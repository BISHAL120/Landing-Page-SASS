"use client"

import { HugeiconsIcon } from "@hugeicons/react"
import { Add01Icon, Cancel01Icon } from "@hugeicons/core-free-icons"

import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { cn } from "@/lib/utils"
import { formatFieldPath } from "@/lib/sections/validate"
import type { FieldDescriptor } from "@/lib/sections/types"

import { productImageUrl } from "@/lib/stores/images"

/**
 * Renders a section's editable content from its field descriptors.
 *
 * A small engine rather than a hand-written form per section: the whole point of
 * a registry is that adding a section is adding a definition, and a section that
 * needed bespoke form code would not be.
 *
 * Values are updated by path so the same code handles a top-level string and a
 * field inside the fourth row of a repeatable list.
 */

type Path = (string | number)[]

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Immutably sets a value at a path, cloning only what it walks through. */
function setIn(target: unknown, path: Path, value: unknown): unknown {
  const [head, ...rest] = path

  if (head === undefined) {
    return value
  }

  if (typeof head === "number") {
    const list = Array.isArray(target) ? [...target] : []
    list[head] = setIn(list[head], rest, value)
    return list
  }

  const record = isPlainObject(target) ? { ...target } : {}
  record[head] = setIn(record[head], rest, value)
  return record
}

function readIn(target: unknown, path: Path): unknown {
  return path.reduce<unknown>((current, segment) => {
    if (current === null || current === undefined) return undefined
    if (typeof segment === "number") {
      return Array.isArray(current) ? current[segment] : undefined
    }
    return isPlainObject(current) ? current[segment] : undefined
  }, target)
}

function newRow(fields: FieldDescriptor[]): Record<string, unknown> {
  const row: Record<string, unknown> = {}

  for (const field of fields) {
    switch (field.kind) {
      case "switch":
        row[field.name] = false
        break
      case "number":
        row[field.name] = field.min ?? 0
        break
      case "list":
        row[field.name] = []
        break
      default:
        row[field.name] = ""
    }
  }

  return row
}

const INPUT_CLASS =
  "h-10 w-full rounded-lg border border-white/15 bg-white/[0.03] px-3 text-sm text-white outline-none placeholder:text-white/30 focus:border-[#FF5C00] focus:ring-3 focus:ring-[#FF5C00]/25"

const TEXTAREA_CLASS =
  "min-h-24 w-full resize-y rounded-lg border border-white/15 bg-white/[0.03] px-3 py-2 text-sm text-white outline-none placeholder:text-white/30 focus:border-[#FF5C00] focus:ring-3 focus:ring-[#FF5C00]/25"

export function SectionFields({
  fields,
  values,
  issues,
  images,
  onChange,
}: {
  fields: FieldDescriptor[]
  values: Record<string, unknown>
  /** Field path to message, for the sections on screen. */
  issues: Map<string, string>
  /** The store's uploaded images, for image fields. */
  images: { storagePath: string; altText: string }[]
  onChange: (next: Record<string, unknown>) => void
}) {
  return (
    <div className="flex flex-col gap-5">
      <FieldGroup
        fields={fields}
        values={values}
        issues={issues}
        images={images}
        path={[]}
        onChange={(path, value) => {
          onChange(setIn(values, path, value) as Record<string, unknown>)
        }}
      />
    </div>
  )
}

function FieldGroup({
  fields,
  values,
  issues,
  images,
  path,
  onChange,
}: {
  fields: FieldDescriptor[]
  values: Record<string, unknown>
  issues: Map<string, string>
  images: { storagePath: string; altText: string }[]
  path: Path
  onChange: (path: Path, value: unknown) => void
}) {
  return (
    <>
      {fields.map((field) => {
        const fieldPath = [...path, field.name]
        const key = formatFieldPath(fieldPath)
        const value = readIn(values, [field.name])
        const error = issues.get(key)

        return (
          <Field
            key={key}
            field={field}
            value={value}
            error={error}
            fieldPath={fieldPath}
            issues={issues}
            images={images}
            onChange={onChange}
          />
        )
      })}
    </>
  )
}

function Field({
  field,
  value,
  error,
  fieldPath,
  issues,
  images,
  onChange,
}: {
  field: FieldDescriptor
  value: unknown
  error?: string
  fieldPath: Path
  /** Passed through so a list row can show its own issues. */
  issues: Map<string, string>
  images: { storagePath: string; altText: string }[]
  onChange: (path: Path, value: unknown) => void
}) {
  if (field.kind === "switch") {
    return (
      <label className="flex items-start justify-between gap-4">
        <span className="flex flex-col gap-0.5">
          <span className="text-sm text-white">{field.label}</span>
          {field.help && (
            <span className="text-xs text-white/40">{field.help}</span>
          )}
        </span>

        <input
          type="checkbox"
          checked={value === true}
          onChange={(event) => onChange(fieldPath, event.target.checked)}
          className="mt-0.5 size-4 shrink-0 accent-[#FF5C00]"
        />
      </label>
    )
  }

  // Ties the label, the control and its error message together. The path is
  // already unique within a section, and only one section's fields are mounted
  // at a time.
  const inputId = `field-${formatFieldPath(fieldPath)}`
  const errorId = `${inputId}-error`

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={inputId} className="text-sm text-white">
        {field.label}
        {field.required && <span className="ml-1 text-[#FF5C00]">*</span>}
      </Label>

      {field.kind === "textarea" && (
        <textarea
          id={inputId}
          value={typeof value === "string" ? value : ""}
          placeholder={field.placeholder}
          maxLength={field.maxLength}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => onChange(fieldPath, event.target.value)}
          className={TEXTAREA_CLASS}
        />
      )}

      {(field.kind === "text" || field.kind === "url") && (
        <input
          id={inputId}
          type="text"
          value={typeof value === "string" ? value : ""}
          placeholder={field.placeholder}
          maxLength={field.maxLength}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => onChange(fieldPath, event.target.value)}
          className={INPUT_CLASS}
        />
      )}

      {field.kind === "datetime" && (
        <input
          id={inputId}
          type="datetime-local"
          value={typeof value === "string" ? value : ""}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => onChange(fieldPath, event.target.value)}
          className={INPUT_CLASS}
        />
      )}

      {field.kind === "number" && (
        <input
          id={inputId}
          type="number"
          value={typeof value === "number" ? value : ""}
          min={field.min}
          max={field.max}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => {
            // An empty number input reads as "", which would be stored as a
            // string and fail the schema. Falling back to the minimum keeps the
            // stored document valid while the merchant retypes.
            const parsed = Number(event.target.value)
            onChange(
              fieldPath,
              Number.isFinite(parsed) ? parsed : (field.min ?? 0)
            )
          }}
          className={cn(INPUT_CLASS, "max-w-32")}
        />
      )}

      {field.kind === "select" && (
        <select
          id={inputId}
          value={typeof value === "string" ? value : ""}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => onChange(fieldPath, event.target.value)}
          className={INPUT_CLASS}
        >
          {field.options?.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}

      {field.kind === "image" && (
        <ImageField
          value={typeof value === "string" ? value : ""}
          images={images}
          onSelect={(storagePath) => onChange(fieldPath, storagePath)}
        />
      )}

      {field.kind === "list" && (
        <ListField
          field={field}
          value={Array.isArray(value) ? value : []}
          fieldPath={fieldPath}
          issues={issues}
          images={images}
          onChange={onChange}
        />
      )}

      {field.help && <p className="text-xs text-white/40">{field.help}</p>}

      {error && (
        <p id={errorId} role="alert" className="text-xs text-red-400">
          {error}
        </p>
      )}
    </div>
  )
}

function ImageField({
  value,
  images,
  onSelect,
}: {
  value: string
  images: { storagePath: string; altText: string }[]
  onSelect: (storagePath: string) => void
}) {
  if (images.length === 0) {
    return (
      <p className="text-xs text-white/40">
        Upload product images first, then choose one here.
      </p>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <ul className="grid grid-cols-4 gap-2 sm:grid-cols-5">
        <li>
          <button
            type="button"
            onClick={() => onSelect("")}
            aria-pressed={value === ""}
            className={cn(
              "flex aspect-square w-full items-center justify-center rounded-lg border text-xs transition-colors",
              value === ""
                ? "border-[#FF5C00] bg-[#FF5C00]/10 text-white"
                : "border-white/10 text-white/40 hover:border-white/25"
            )}
          >
            None
          </button>
        </li>

        {images.map((image) => (
          <li key={image.storagePath}>
            <button
              type="button"
              onClick={() => onSelect(image.storagePath)}
              aria-pressed={value === image.storagePath}
              aria-label={image.altText || "Product image"}
              className={cn(
                "relative block aspect-square w-full overflow-hidden rounded-lg border transition-colors",
                value === image.storagePath
                  ? "border-[#FF5C00]"
                  : "border-white/10 hover:border-white/25"
              )}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={productImageUrl(image.storagePath)}
                alt=""
                className="absolute inset-0 h-full w-full object-cover"
              />
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function ListField({
  field,
  value,
  fieldPath,
  issues,
  images,
  onChange,
}: {
  field: FieldDescriptor
  value: unknown[]
  fieldPath: Path
  issues: Map<string, string>
  images: { storagePath: string; altText: string }[]
  onChange: (path: Path, value: unknown) => void
}) {
  const itemFields = field.itemFields ?? []
  const max = field.maxItems ?? 12
  const atLimit = value.length >= max

  function updateRow(index: number) {
    return (rowPath: Path, rowValue: unknown) => {
      // The nested group reports paths relative to the row, so they are
      // re-rooted onto this list before being applied.
      onChange([...fieldPath, index, ...rowPath], rowValue)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {value.length === 0 && (
        <p className="text-xs text-white/40">Nothing added yet.</p>
      )}

      {value.map((row, index) => (
        <div
          key={index}
          className="flex flex-col gap-4 rounded-lg border border-white/10 bg-white/[0.02] p-4"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium tracking-wide text-white/40 uppercase">
              {field.itemLabel ?? "Item"} {index + 1}
            </span>

            <button
              type="button"
              onClick={() =>
                onChange(
                  fieldPath,
                  value.filter((_, position) => position !== index)
                )
              }
              aria-label={`Remove ${field.itemLabel ?? "item"} ${index + 1}`}
              className="flex size-7 items-center justify-center rounded-lg text-white/40 transition-colors hover:bg-red-500/10 hover:text-red-400"
            >
              <HugeiconsIcon icon={Cancel01Icon} className="size-4" />
            </button>
          </div>

          <FieldGroup
            fields={itemFields}
            values={isPlainObject(row) ? row : {}}
            // Row issues are keyed by their full path (`items[0].question`), the
            // same way the validator writes them, so a missing answer is
            // reported on the row instead of only in the summary list.
            issues={issues}
            images={images}
            path={[...fieldPath, index]}
            onChange={updateRow(index)}
          />
        </div>
      ))}

      <div>
        <Button
          type="button"
          variant="outline"
          disabled={atLimit}
          onClick={() => onChange(fieldPath, [...value, newRow(itemFields)])}
          className="h-9 rounded-lg border-white/15 bg-transparent text-xs text-white/80 hover:bg-white/5 hover:text-white"
        >
          <HugeiconsIcon icon={Add01Icon} className="size-4" />
          Add {field.itemLabel?.toLowerCase() ?? "item"}
        </Button>
      </div>
    </div>
  )
}
