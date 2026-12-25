/**
 * Flash-sale countdown section checks: registry entry, editable fields,
 * renderer key, publishing validation and expired-state arithmetic.
 *
 *   pnpm test:sections
 */
import { createChecker } from "../helpers/env.ts"
import { getSectionDefinition } from "../../lib/sections/registry.ts"
import { RENDERER_KEYS } from "../../lib/sections/renderer-keys.ts"
import { sectionKey } from "../../lib/sections/types.ts"
import { validateDocument } from "../../lib/sections/validate.ts"
import { countdownRemaining, parseDhakaLocal } from "../../lib/offers/time.ts"

const { check, finish } = createChecker()

const definition = getSectionDefinition("flash-sale", "countdown", 1)
const key = sectionKey("flash-sale", "countdown", 1)

check("the flash-sale countdown section is registered", definition !== null)
check(
  "the flash-sale countdown section has a renderer key",
  (RENDERER_KEYS as readonly string[]).includes(key)
)

if (!definition) {
  finish("sections-offers")
} else {
  check(
    "the flash-sale section is published under CTA",
    definition.status === "PUBLISHED" && definition.category === "CTA",
    { status: definition.status, category: definition.category }
  )

  const endsAtField = definition.fields.find((field) => field.name === "endsAt")
  const ctaField = definition.fields.find((field) => field.name === "ctaHref")

  check(
    "endsAt is a required datetime field",
    endsAtField?.kind === "datetime" && endsAtField.required === true,
    endsAtField
  )
  check(
    "the CTA points at the order form by default",
    (definition.defaults as { ctaHref?: string }).ctaHref === "#checkout" &&
      ctaField !== undefined,
    definition.defaults
  )

  const props = {
    ...(definition.defaults as Record<string, unknown>),
    endsAt: "2026-12-31T23:59",
  }

  const document = {
    schemaVersion: 1,
    sections: [
      {
        instanceId: "flash",
        component: "flash-sale",
        variant: "countdown",
        version: 1,
        props,
      },
    ],
  }

  const valid = validateDocument(document)

  check(
    "a configured flash-sale section renders and is publishable",
    valid.renderable.length === 1 && valid.publishable,
    valid.issues
  )

  const missingEndsAt = validateDocument({
    ...document,
    sections: [
      {
        ...document.sections[0]!,
        props: { ...props, endsAt: "" },
      },
    ],
  })

  check(
    "a flash-sale section without an end time renders but blocks publishing",
    missingEndsAt.renderable.length === 1 && !missingEndsAt.publishable,
    missingEndsAt.issues
  )

  const expiredDocument = validateDocument({
    ...document,
    sections: [
      {
        ...document.sections[0]!,
        props: { ...props, endsAt: "2020-01-01T00:00" },
      },
    ],
  })

  check(
    "an expired flash-sale section still renders gracefully at the document level",
    expiredDocument.renderable.length === 1
  )

  const expiredEnds = parseDhakaLocal("2020-01-01T00:00")
  const futureEnds = parseDhakaLocal("2099-01-01T00:00")

  check(
    "countdown arithmetic reports an expired sale and an active one",
    expiredEnds !== null &&
      countdownRemaining(expiredEnds.getTime(), Date.now()).expired === true &&
      futureEnds !== null &&
      countdownRemaining(futureEnds.getTime(), Date.now()).expired === false
  )
}

finish("sections-offers")
