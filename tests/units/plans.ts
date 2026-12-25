/**
 * How a plan is described to a visitor.
 *
 * Pure - no database, no network. These are the strings a pricing card and an
 * onboarding step render, and a wrong one is not an error anybody sees: "৳2900"
 * beside a ৳2,900 plan reads as a different, smaller price, and "1 stores" reads
 * as a product nobody finished.
 *
 *   pnpm test:units
 */
import { createChecker } from "../helpers/env.ts"
import { describePlanLimit } from "../../lib/plans/public.ts"
import { formatPrice } from "../../lib/stores/schema.ts"

const { check, finish } = createChecker()

// --- Money -----------------------------------------------------------------

check(
  "BDT amounts are grouped",
  formatPrice(290000, "BDT") === "৳2,900.00",
  formatPrice(290000, "BDT")
)

check(
  "a yearly price is grouped too",
  formatPrice(7590000, "BDT") === "৳75,900.00",
  formatPrice(7590000, "BDT")
)

check(
  "a non-launch currency falls back to its code, grouped",
  formatPrice(2900, "USD") === "29.00 USD",
  formatPrice(2900, "USD")
)

check(
  "zero is still zero",
  formatPrice(0, "BDT") === "৳0.00",
  formatPrice(0, "BDT")
)

check(
  "an unknown currency falls back to its code, grouped",
  formatPrice(123450, "XYZ") === "1,234.50 XYZ",
  formatPrice(123450, "XYZ")
)

// --- Limits ----------------------------------------------------------------

check(
  "a limit of one is singular",
  describePlanLimit({ name: "Stores", unit: "stores" }, 1) === "1 store",
  describePlanLimit({ name: "Stores", unit: "stores" }, 1)
)

check(
  "a limit above one is plural",
  describePlanLimit({ name: "Stores", unit: "stores" }, 3) === "3 stores",
  describePlanLimit({ name: "Stores", unit: "stores" }, 3)
)

check(
  "an unlimited count reads as unlimited",
  describePlanLimit({ name: "Monthly orders", unit: "orders" }, null) ===
    "Unlimited orders",
  describePlanLimit({ name: "Monthly orders", unit: "orders" }, null)
)

check(
  "unlimited bytes read as storage, not as a count of bytes",
  describePlanLimit({ name: "Storage", unit: "bytes" }, null) ===
    "Unlimited storage",
  describePlanLimit({ name: "Storage", unit: "bytes" }, null)
)

check(
  "a byte limit is formatted as a size",
  describePlanLimit({ name: "Storage", unit: "bytes" }, 104857600) ===
    "100 MB storage",
  describePlanLimit({ name: "Storage", unit: "bytes" }, 104857600)
)

check(
  "a unit with no known singular keeps its stored form rather than being mangled",
  describePlanLimit({ name: "People", unit: "people" }, 1) === "1 people",
  describePlanLimit({ name: "People", unit: "people" }, 1)
)

check(
  "a feature with no unit falls back to its name",
  describePlanLimit({ name: "Stores", unit: null }, 2) === "2 stores",
  describePlanLimit({ name: "Stores", unit: null }, 2)
)

check(
  "a boolean value is not rendered as a limit",
  describePlanLimit({ name: "Analytics", unit: null }, true) === null,
  describePlanLimit({ name: "Analytics", unit: null }, true)
)

finish("plans")
