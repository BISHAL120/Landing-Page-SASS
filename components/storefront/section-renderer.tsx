"use client"

import { createElement } from "react"

import {
  renderableSections,
  type ResolvedSection,
} from "@/lib/sections/validate"
import { sectionKey } from "@/lib/sections/types"

import { getSectionRenderer } from "./renderers"

/**
 * Renders one resolved section.
 *
 * This is the last line of defence for the whole feature. A stored document is
 * only ever rendered by looking its key up in the compiled map; a section that
 * is not in this build returns null rather than reaching for anything dynamic.
 * There is no HTML injection anywhere in the storefront, and no code is loaded
 * from the database or from storage.
 *
 * The props passed down have already been parsed against the section's own
 * schema by validateDocument, so the loose typing on the map is safe at the
 * point of use.
 */
export function SectionRenderer({ section }: { section: ResolvedSection }) {
  const key = sectionKey(
    section.definition.component,
    section.definition.variant,
    section.definition.version
  )

  const Component = getSectionRenderer(key)

  if (!Component) {
    return null
  }

  // createElement rather than JSX: assigning a component to a variable and
  // rendering it as an element reads to the React compiler as creating a
  // component during render, which it cannot memoise safely. This is a lookup,
  // not a definition, so the call form states that plainly.
  return createElement(Component, { props: section.props })
}

/**
 * Renders a whole page document.
 *
 * Validation happens here rather than at the call site, so every consumer — the
 * public storefront and the editor's preview alike — gets the same filtering for
 * free and cannot forget it.
 */
export function StorefrontDocument({ document }: { document: unknown }) {
  const sections = renderableSections(document)

  return (
    <>
      {sections.map((section) => (
        <SectionRenderer key={section.instanceId} section={section} />
      ))}
    </>
  )
}
