/**
 * Product catalogue — Neon/PGlite port of tests/isolation/products.ts.
 */
import {
  addMembership,
  attempt,
  createChecker,
  createStoreFor,
  createWorkspaceFor,
  seedUser,
  withIsolationDb,
  type Attempt,
  type IsolationDb,
} from "./harness.ts"

const { check, finish } = createChecker()

type Fixture = {
  userId: string
  workspaceId: string
  storeId: string
}

async function createFixture(db: IsolationDb, name: string): Promise<Fixture> {
  const user = await seedUser(db, {
    email: `product-${name}@example.com`,
    fullName: `${name} Tester`,
  })
  const workspace = await createWorkspaceFor(db, {
    userId: user.id,
    name: `${name} Co`,
    slug: `${name}-prod-workspace`,
  })
  const store = await createStoreFor(db, {
    userId: user.id,
    workspaceId: workspace.id,
    name: `${name} Store`,
    subdomain: `${name}-prod`,
    currency: "BDT",
  })
  return { userId: user.id, workspaceId: workspace.id, storeId: store.id }
}

function productPayload(overrides: Record<string, unknown> = {}) {
  return {
    title: "Noise Cancelling Headphones",
    summary: "Pure sound",
    description: "Built for focus.",
    sku: "SONIC-ONE",
    price_minor: 19900,
    compare_at_price_minor: 24900,
    cost_per_item_minor: 8000,
    availability: "AVAILABLE",
    track_inventory: true,
    stock_quantity: 12,
    low_stock_threshold: 3,
    allow_backorder: false,
    requires_shipping: true,
    weight_grams: 450,
    taxable: true,
    meta_title: "Noise Cancelling Headphones | Sonic One",
    meta_description: "40-hour battery. Free shipping.",
    ...overrides,
  }
}

async function saveProduct(
  db: IsolationDb,
  userId: string,
  workspaceId: string,
  target: { workspaceId: string; storeId: string },
  data: Record<string, unknown>,
  children: {
    variants?: unknown[]
    addons?: unknown[]
    images?: unknown[]
  } = {}
): Promise<Attempt<string>> {
  return attempt(() =>
    db.user(userId, workspaceId, async (client) => {
      const result = await client.query(
        `select public.save_product($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb) as id`,
        [
          target.workspaceId,
          target.storeId,
          JSON.stringify(data),
          JSON.stringify(children.variants ?? []),
          JSON.stringify(children.addons ?? []),
          JSON.stringify(children.images ?? []),
        ]
      )
      return (result.rows[0] as { id: string }).id
    })
  )
}

withIsolationDb(async (db) => {
  const owner = await createFixture(db, "owner")
  const staff = await createFixture(db, "staff")
  const outsider = await createFixture(db, "outsider")

  const ownerTarget = { workspaceId: owner.workspaceId, storeId: owner.storeId }

  // -------------------------------------------------------------------------
  // Creating the product
  // -------------------------------------------------------------------------

  const created = await saveProduct(db, owner.userId, owner.workspaceId, ownerTarget, productPayload())
  check("a store can save its product", created.ok, created)
  const productId = created.ok ? created.value : ""

  const productRows = await db.service(async (client) =>
    client.query(
      `select title, sku, price_minor, compare_at_price_minor,
              cost_per_item_minor, track_inventory, stock_quantity,
              low_stock_threshold, weight_grams, meta_title, meta_description,
              currency
       from public.products where id = $1`,
      [productId]
    )
  )
  const product = productRows.rows[0] as Record<string, unknown> | undefined

  check(
    "commerce fields round-trip",
    product?.sku === "SONIC-ONE" &&
      product?.price_minor === 19900 &&
      product?.compare_at_price_minor === 24900 &&
      product?.cost_per_item_minor === 8000 &&
      product?.track_inventory === true &&
      product?.stock_quantity === 12 &&
      product?.low_stock_threshold === 3 &&
      product?.weight_grams === 450,
    product
  )

  check(
    "SEO fields round-trip",
    product?.meta_title === "Noise Cancelling Headphones | Sonic One" &&
      product?.meta_description === "40-hour battery. Free shipping.",
    { meta_title: product?.meta_title }
  )

  check(
    "the product inherits the store's currency",
    product?.currency === "BDT",
    product?.currency
  )

  // -------------------------------------------------------------------------
  // Children
  // -------------------------------------------------------------------------

  const images = [
    { storage_path: `${owner.workspaceId}/${owner.storeId}/one.png`, alt_text: "Front" },
    { storage_path: `${owner.workspaceId}/${owner.storeId}/two.png`, alt_text: "Side" },
    { storage_path: `${owner.workspaceId}/${owner.storeId}/three.png`, alt_text: "Back" },
  ]
  const variants = [
    { name: "Small", price_minor: 19900, stock_quantity: 4, is_active: true },
    { name: "Large", price_minor: 21900, stock_quantity: 8, is_active: true },
    { name: "Retired", price_minor: 9900, stock_quantity: 0, is_active: false },
  ]
  const addons = [
    { name: "Gift wrapping", price_minor: 500, max_quantity: 1 },
    { name: "Extended warranty", price_minor: 2500, max_quantity: 2 },
  ]

  const childSave = await saveProduct(
    db,
    owner.userId,
    owner.workspaceId,
    ownerTarget,
    productPayload(),
    { images, variants, addons }
  )
  check("saving with children succeeds", childSave.ok, childSave)

  const savedImages = await db.user(owner.userId, owner.workspaceId, async (client) => {
    const result = await client.query(
      `select storage_path, alt_text, position, is_primary
       from public.product_images where product_id = $1 order by position`,
      [productId]
    )
    return result.rows as {
      storage_path: string
      alt_text: string | null
      position: number
      is_primary: boolean
    }[]
  })
  check(
    "images are stored in submitted order with the first as primary",
    savedImages.length === 3 &&
      savedImages[0]?.is_primary === true &&
      savedImages[1]?.is_primary === false &&
      savedImages[2]?.is_primary === false &&
      savedImages[0]?.position === 0,
    savedImages
  )
  check(
    "image alt text round-trips",
    savedImages[0]?.alt_text === "Front",
    savedImages[0]
  )

  const savedVariants = await db.user(owner.userId, owner.workspaceId, async (client) => {
    const result = await client.query(
      `select name, price_minor, stock_quantity, is_active, position
       from public.product_variants where product_id = $1 order by position`,
      [productId]
    )
    return result.rows as {
      name: string
      price_minor: number
      stock_quantity: number
      is_active: boolean
      position: number
    }[]
  })
  check(
    "variants keep their own price and stock",
    savedVariants.length === 3 &&
      savedVariants[0]?.name === "Small" &&
      savedVariants[0]?.price_minor === 19900 &&
      savedVariants[1]?.price_minor === 21900 &&
      savedVariants[1]?.stock_quantity === 8,
    savedVariants
  )
  check(
    "an inactive variant is stored but flagged",
    savedVariants[2]?.is_active === false,
    savedVariants[2]
  )

  const savedAddons = await db.user(owner.userId, owner.workspaceId, async (client) => {
    const result = await client.query(
      `select name, price_minor, max_quantity, is_optional
       from public.product_addons where product_id = $1 order by position`,
      [productId]
    )
    return result.rows as {
      name: string
      price_minor: number
      max_quantity: number | null
      is_optional: boolean
    }[]
  })
  check(
    "add-ons are stored and optional by default",
    savedAddons.length === 2 &&
      savedAddons[0]?.name === "Gift wrapping" &&
      savedAddons[0]?.price_minor === 500 &&
      savedAddons[1]?.max_quantity === 2 &&
      savedAddons.every((addon) => addon.is_optional),
    savedAddons
  )

  // -------------------------------------------------------------------------
  // Reconciliation rather than duplication
  // -------------------------------------------------------------------------

  const beforeIds = await db.user(owner.userId, owner.workspaceId, async (client) => {
    const result = await client.query(
      "select id::text as id, name from public.product_variants where product_id = $1",
      [productId]
    )
    return result.rows as { id: string; name: string }[]
  })

  const update = await saveProduct(
    db,
    owner.userId,
    owner.workspaceId,
    ownerTarget,
    productPayload({ price_minor: 20900 }),
    {
      images: [images[0]!, images[2]!],
      variants: [
        { name: "Small", price_minor: 20900, stock_quantity: 2, is_active: true },
        { name: "Large", price_minor: 21900, stock_quantity: 8, is_active: true },
      ],
      addons: [addons[0]!],
    }
  )
  check("re-saving succeeds", update.ok, update)

  const afterImages = await db.user(owner.userId, owner.workspaceId, async (client) => {
    const result = await client.query(
      `select storage_path, position from public.product_images
       where product_id = $1 order by position`,
      [productId]
    )
    return result.rows as { storage_path: string; position: number }[]
  })
  check(
    "a removed image is deleted",
    afterImages.length === 2 &&
      afterImages[0]?.storage_path.endsWith("one.png") === true &&
      afterImages[1]?.storage_path.endsWith("three.png") === true,
    afterImages
  )

  const afterVariants = await db.user(owner.userId, owner.workspaceId, async (client) => {
    const result = await client.query(
      `select id::text as id, name, price_minor, stock_quantity
       from public.product_variants where product_id = $1 order by position`,
      [productId]
    )
    return result.rows as {
      id: string
      name: string
      price_minor: number
      stock_quantity: number
    }[]
  })
  check(
    "an omitted variant is deleted",
    afterVariants.length === 2 &&
      !afterVariants.some((variant) => variant.name === "Retired"),
    afterVariants
  )
  check(
    "a surviving variant keeps its id and takes the new values",
    afterVariants[0]?.id === beforeIds.find((row) => row.name === "Small")?.id &&
      afterVariants[0]?.price_minor === 20900 &&
      afterVariants[0]?.stock_quantity === 2,
    { after: afterVariants[0], before: beforeIds }
  )

  const afterAddons = await db.user(owner.userId, owner.workspaceId, async (client) => {
    const result = await client.query(
      "select name from public.product_addons where product_id = $1",
      [productId]
    )
    return result.rows as { name: string }[]
  })
  check(
    "an omitted add-on is deleted",
    afterAddons.length === 1 && afterAddons[0]?.name === "Gift wrapping",
    afterAddons
  )

  const foreignImages = await db.user(outsider.userId, outsider.workspaceId, async (client) => {
    const result = await client.query(
      "select id from public.product_images where product_id = $1",
      [productId]
    )
    return result.rows
  })
  const foreignVariants = await db.user(outsider.userId, outsider.workspaceId, async (client) => {
    const result = await client.query(
      "select id from public.product_variants where product_id = $1",
      [productId]
    )
    return result.rows
  })
  const foreignAddons = await db.user(outsider.userId, outsider.workspaceId, async (client) => {
    const result = await client.query(
      "select id from public.product_addons where product_id = $1",
      [productId]
    )
    return result.rows
  })
  check(
    "a non-member reads none of another workspace's product images",
    foreignImages.length === 0,
    foreignImages
  )
  check(
    "a non-member reads none of another workspace's product variants",
    foreignVariants.length === 0,
    foreignVariants
  )
  check(
    "a non-member reads none of another workspace's product add-ons",
    foreignAddons.length === 0,
    foreignAddons
  )

  const clear = await saveProduct(db, owner.userId, owner.workspaceId, ownerTarget, productPayload())
  const clearedCounts = await db.service(async (client) => {
    const imagesCount = await client.query(
      "select count(*)::int as c from public.product_images where product_id = $1",
      [productId]
    )
    const variantsCount = await client.query(
      "select count(*)::int as c from public.product_variants where product_id = $1",
      [productId]
    )
    const addonsCount = await client.query(
      "select count(*)::int as c from public.product_addons where product_id = $1",
      [productId]
    )
    return {
      images: Number((imagesCount.rows[0] as { c: number }).c),
      variants: Number((variantsCount.rows[0] as { c: number }).c),
      addons: Number((addonsCount.rows[0] as { c: number }).c),
    }
  })
  check(
    "saving with empty child arrays clears them all",
    clear.ok &&
      clearedCounts.images === 0 &&
      clearedCounts.variants === 0 &&
      clearedCounts.addons === 0,
    clearedCounts
  )

  const stillProduct = await db.user(owner.userId, owner.workspaceId, async (client) => {
    const result = await client.query(
      "select id::text as id, title from public.products where id = $1",
      [productId]
    )
    return result.rows[0] as { id: string; title: string } | undefined
  })
  check(
    "clearing children does not delete the product itself",
    stillProduct?.id === productId,
    stillProduct
  )

  const allProducts = await db.user(owner.userId, owner.workspaceId, async (client) => {
    const result = await client.query(
      "select id from public.products where store_id = $1",
      [owner.storeId]
    )
    return result.rows
  })
  check(
    "a store still has exactly one product after all those saves",
    allProducts.length === 1,
    allProducts
  )

  // -------------------------------------------------------------------------
  // Two stores in one workspace keep independent products
  // -------------------------------------------------------------------------

  const secondStore = await db.service(async (client) => {
    const result = await client.query(
      `insert into public.stores (workspace_id, name, subdomain, currency, created_by)
       values ($1, 'Second Store', 'second-prod', 'BDT', $2)
       returning id::text as id`,
      [owner.workspaceId, owner.userId]
    )
    return (result.rows[0] as { id: string }).id
  })

  const secondPath = `${owner.workspaceId}/${secondStore}/other-store.png`
  const secondSave = await saveProduct(
    db,
    owner.userId,
    owner.workspaceId,
    { workspaceId: owner.workspaceId, storeId: secondStore },
    productPayload({ title: "Second product" }),
    { images: [{ storage_path: secondPath, alt_text: "Second" }] }
  )
  check("a second store can save its own product", secondSave.ok, secondSave)

  await saveProduct(
    db,
    owner.userId,
    owner.workspaceId,
    ownerTarget,
    productPayload({ title: "First product again" }),
    {
      images: [
        {
          storage_path: `${owner.workspaceId}/${owner.storeId}/first-again.png`,
          alt_text: "First",
        },
      ],
    }
  )

  const rowsAfter = await db.service(async (client) => {
    const result = await client.query(
      "select storage_path from public.product_images where workspace_id = $1",
      [owner.workspaceId]
    )
    return result.rows as { storage_path: string }[]
  })
  check(
    "each store keeps its own image rows when the other is re-saved",
    rowsAfter.length === 2 &&
      rowsAfter.some((row) => row.storage_path === secondPath),
    rowsAfter
  )

  const secondProduct = await db.service(async (client) => {
    const result = await client.query(
      "select title from public.products where store_id = $1",
      [secondStore]
    )
    return result.rows[0] as { title: string } | undefined
  })
  check(
    "re-saving one store does not touch the other store's product",
    secondProduct?.title === "Second product",
    secondProduct
  )

  // -------------------------------------------------------------------------
  // Authorization
  // -------------------------------------------------------------------------

  await addMembership(db, {
    workspaceId: owner.workspaceId,
    userId: staff.userId,
    role: "STAFF",
  })

  const beforeRefused = await db.service(async (client) => {
    const result = await client.query(
      "select title, price_minor from public.products where id = $1",
      [productId]
    )
    return result.rows[0]
  })

  const staffError = await saveProduct(
    db,
    staff.userId,
    staff.workspaceId,
    ownerTarget,
    productPayload()
  )
  check(
    "STAFF cannot edit the product",
    !staffError.ok && staffError.code === "42501",
    staffError
  )

  const outsiderError = await saveProduct(
    db,
    outsider.userId,
    outsider.workspaceId,
    ownerTarget,
    productPayload()
  )
  check(
    "a non-member cannot edit another workspace's product",
    !outsiderError.ok && outsiderError.code === "42501",
    outsiderError
  )

  const unchanged = await db.service(async (client) => {
    const result = await client.query(
      "select title, price_minor from public.products where id = $1",
      [productId]
    )
    return result.rows[0]
  })
  check(
    "refused saves changed nothing",
    JSON.stringify(unchanged) === JSON.stringify(beforeRefused),
    { before: beforeRefused, after: unchanged }
  )

  const crossStore = await attempt(() =>
    db.user(outsider.userId, outsider.workspaceId, async (client) => {
      await client.query(
        "select public.save_product($1, $2, $3::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb)",
        [
          outsider.workspaceId,
          owner.storeId,
          JSON.stringify(productPayload({ title: "Hijacked" })),
        ]
      )
    })
  )
  check(
    "a store from another workspace is rejected",
    !crossStore.ok && crossStore.code === "P0010",
    crossStore
  )

  const noTitle = await saveProduct(
    db,
    owner.userId,
    owner.workspaceId,
    ownerTarget,
    productPayload({ title: "   " })
  )
  check(
    "a product with no name is rejected",
    !noTitle.ok && noTitle.code === "22023",
    noTitle
  )

  // -------------------------------------------------------------------------
  // Media accounting
  // -------------------------------------------------------------------------

  const MEASURED_BYTES = 120_000
  const measured = await saveProduct(
    db,
    owner.userId,
    owner.workspaceId,
    ownerTarget,
    productPayload({ title: "Measured" }),
    {
      images: [
        {
          storage_path: `${owner.workspaceId}/${owner.storeId}/measured.png`,
          alt_text: "",
          byte_size: MEASURED_BYTES,
        },
      ],
    }
  )
  check("a save records the size it was given", measured.ok, measured)

  const recorded = await db.service(async (client) => {
    const result = await client.query(
      "select byte_size from public.product_images where storage_path = $1",
      [`${owner.workspaceId}/${owner.storeId}/measured.png`]
    )
    return result.rows[0] as { byte_size: number } | undefined
  })
  check(
    "the measured size is stored on the row",
    recorded?.byte_size === MEASURED_BYTES,
    recorded
  )

  const usedBytes = await db.user(owner.userId, owner.workspaceId, async (client) => {
    const result = await client.query(
      "select public.workspace_storage_bytes($1) as value",
      [owner.workspaceId]
    )
    return Number((result.rows[0] as { value: unknown }).value)
  })
  check(
    "a workspace's usage is the sum of its recorded image sizes",
    usedBytes === MEASURED_BYTES,
    usedBytes
  )

  const foreignUsage = await db.user(owner.userId, owner.workspaceId, async (client) => {
    const result = await client.query(
      "select public.workspace_storage_bytes($1) as value",
      [outsider.workspaceId]
    )
    return Number((result.rows[0] as { value: unknown }).value)
  })
  check(
    "another workspace's images are not counted",
    foreignUsage === 0,
    foreignUsage
  )

  const leakedUsage = await db.user(outsider.userId, outsider.workspaceId, async (client) => {
    const result = await client.query(
      "select public.workspace_storage_bytes($1) as value",
      [owner.workspaceId]
    )
    return Number((result.rows[0] as { value: unknown }).value)
  })
  check(
    "a non-member cannot read another workspace's usage",
    leakedUsage === 0,
    leakedUsage
  )

  await saveProduct(
    db,
    owner.userId,
    owner.workspaceId,
    ownerTarget,
    productPayload({ title: "Floored" }),
    {
      images: [
        {
          storage_path: `${owner.workspaceId}/${owner.storeId}/negative.png`,
          alt_text: "",
          byte_size: -1,
        },
      ],
    }
  )
  const floored = await db.service(async (client) => {
    const result = await client.query(
      "select byte_size from public.product_images where storage_path = $1",
      [`${owner.workspaceId}/${owner.storeId}/negative.png`]
    )
    return result.rows[0] as { byte_size: number } | undefined
  })
  check("a negative size is recorded as zero", floored?.byte_size === 0, floored)

  finish("products")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
