import { z } from "zod"

import { MAX_QUANTITY } from "@/lib/commerce/checkout"

import { styleFields, switchField, textField, textareaField } from "../fields"
import type { SectionDefinition } from "../types"

/**
 * The order form.
 *
 * The only section that does not merely display: it posts to the checkout API
 * and sends the shopper to a payment page. Everything about what it *is* stays
 * declared here, so the editor, the validator and the renderer agree without any
 * of them special-casing it.
 *
 * It reads the product from the storefront context rather than from its own
 * props on purpose. A section cannot name the price: the price is the store's
 * product, and `create_order` reads it from the database again when the order is
 * placed. Nothing a merchant types here, and nothing a shopper sends, can change
 * what is charged.
 */

const schema = z.object({
  heading: z.string().max(120),
  subheading: z.string().max(300),
  buttonLabel: z.string().max(40),
  askForPhone: z.boolean(),
  askForNotes: z.boolean(),
  consentLabel: z.string().max(200),
  background: z.enum(["default", "muted", "accent"]),
  spacing: z.enum(["compact", "normal", "roomy"]),
})

export type CheckoutFormProps = z.infer<typeof schema>

export const checkoutForm: SectionDefinition<CheckoutFormProps> = {
  component: "checkout",
  variant: "form",
  version: 1,
  name: "Checkout — order form",
  description: "Takes the order: name, email, quantity and the pay button.",
  category: "CHECKOUT",
  tags: ["checkout", "order", "buy", "payment", "form"],
  status: "PUBLISHED",
  fields: [
    textField("heading", "Heading", {
      placeholder: "Order yours",
      required: true,
      maxLength: 120,
    }),
    textareaField("subheading", "Supporting text", {
      placeholder: "We will confirm delivery after you order.",
      maxLength: 300,
    }),
    textField("buttonLabel", "Button label", {
      placeholder: "Place order",
      required: true,
      maxLength: 40,
    }),
    switchField("askForPhone", "Ask for a phone number", {
      help: "Useful for delivery questions. Off by default, because every extra field is a reason not to finish.",
    }),
    switchField("askForNotes", "Ask for delivery notes", {
      help: "Lets the shopper add instructions for the courier.",
    }),
    textField("consentLabel", "Consent label", {
      help: "Leave empty to not ask. Shown beside an unticked box, and the shopper's answer is stored with the order.",
      maxLength: 200,
    }),
    ...styleFields({ background: true, spacing: true }),
  ],
  schema,
  defaults: {
    heading: "Order yours",
    subheading: "Enter your details and we will take it from there.",
    buttonLabel: "Place order",
    askForPhone: false,
    askForNotes: false,
    consentLabel: "",
    // Muted so the form reads as a distinct step rather than as more page.
    background: "muted",
    spacing: "normal",
  },
}

/** The quantity choices offered, bounded by what create_order will accept. */
export const CHECKOUT_QUANTITIES = Array.from(
  { length: MAX_QUANTITY },
  (_, index) => index + 1
)
