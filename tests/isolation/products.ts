/**
 * Product catalogue tests.
 *
 * The product form writes four tables at once, so the cases that matter are the
 * ones a partial write would corrupt: children being replaced rather than
 * duplicated, the single-primary-image rule, and storage paths being scoped to
 * the owning workspace.
 *
 *   pnpm legacy:products
 */
import { createClient, type SupabaseClient } from "../helpers/legacy-supabase.ts"

import { createChecker, loadTestConfig } from "../helpers/env.ts"

const config = loadTestConfig()
const { url, publishableKey: anonKey, serviceRoleKey } = config
const { check, finish } = createChecker()

const RUN_ID = Date.now().toString(36)
const PASSWORD = "product-test-password-1234"

const admin = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

type Fixture = {
  userId: string
  client: SupabaseClient
  workspaceId: string
  storeId: string
}

async function createFixture(name: string): Promise<Fixture> {
  const email = `product-${name}-${RUN_ID}@example.com`

  const { data: created, error } = await admin.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: `${name} Tester` },
  })

  if (error || !created.user) {
    throw new Error(`could not create ${name}: ${error?.message}`)
  }

  const client = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  })

  if (signInError) {
    throw new Error(`could not sign in ${name}: ${signInError.message}`)
  }

  const { data: workspace, error: workspaceError } = await client.rpc(
    "create_workspace",
    { workspace_name: `${name} Co`, workspace_slug: `${name}-prod-${RUN_ID}` }
  )

  if (workspaceError || !workspace) {
    throw new Error(`could not create workspace: ${workspaceError?.message}`)
  }

  const { data: store, error: storeError } = await client.rpc("create_store", {
    target_workspace_id: workspace.id,
    store_name: `${name} Store`,
    store_subdomain: `${name}-${RUN_ID}`,
    store_currency: "BDT",
  })

  if (storeError || !store) {
    throw new Error(`could not create store: ${storeError?.message}`)
  }

  return {
    userId: created.user.id,
    client,
    workspaceId: workspace.id,
    storeId: store.id,
  }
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

/**
 * Saves a product.
 *
 * Defaults to the fixture's own workspace and store. Authorization cases must
 * point at *another* workspace: a fixture is always the owner of its own, so
 * testing "STAFF cannot edit" against it would pass for the wrong reason.
 */
async function saveProduct(
  fixture: Fixture,
  data: Record<string, unknown>,
  children: {
    variants?: unknown[]
    addons?: unknown[]
    images?: unknown[]
  } = {},
  target?: { workspaceId: string; storeId: string }
) {
  return fixture.client.rpc("save_product", {
    target_workspace_id: target?.workspaceId ?? fixture.workspaceId,
    target_store_id: target?.storeId ?? fixture.storeId,
    product_data: data,
    variants_data: children.variants ?? [],
    addons_data: children.addons ?? [],
    images_data: children.images ?? [],
  })
}

async function main() {
  console.log(`Product test (${config.target})\n`)

  let owner: Fixture | undefined
  let staff: Fixture | undefined
  let outsider: Fixture | undefined

  try {
    owner = await createFixture("owner")
    staff = await createFixture("staff")
    outsider = await createFixture("outsider")

    // -----------------------------------------------------------------------
    // Creating the product
    // -----------------------------------------------------------------------

    const { data: productId, error: createError } = await saveProduct(
      owner,
      productPayload()
    )

    check("a store can save its product", !createError && !!productId, {
      error: createError?.message,
    })

    const { data: product } = await admin
      .from("products")
      .select("*")
      .eq("id", productId ?? "")
      .single()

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

    // -----------------------------------------------------------------------
    // Children
    // -----------------------------------------------------------------------

    const images = [
      {
        storage_path: `${owner.workspaceId}/${owner.storeId}/one.png`,
        alt_text: "Front",
      },
      {
        storage_path: `${owner.workspaceId}/${owner.storeId}/two.png`,
        alt_text: "Side",
      },
      {
        storage_path: `${owner.workspaceId}/${owner.storeId}/three.png`,
        alt_text: "Back",
      },
    ]

    const variants = [
      { name: "Small", price_minor: 19900, stock_quantity: 4, is_active: true },
      { name: "Large", price_minor: 21900, stock_quantity: 8, is_active: true },
      {
        name: "Retired",
        price_minor: 9900,
        stock_quantity: 0,
        is_active: false,
      },
    ]

    const addons = [
      { name: "Gift wrapping", price_minor: 500, max_quantity: 1 },
      { name: "Extended warranty", price_minor: 2500, max_quantity: 2 },
    ]

    const { error: childError } = await saveProduct(owner, productPayload(), {
      images,
      variants,
      addons,
    })

    check("saving with children succeeds", !childError, {
      error: childError?.message,
    })

    const { data: savedImages } = await owner.client
      .from("product_images")
      .select("storage_path, alt_text, position, is_primary")
      .eq("product_id", productId ?? "")
      .order("position")

    check(
      "images are stored in submitted order with the first as primary",
      savedImages?.length === 3 &&
        savedImages[0].is_primary === true &&
        savedImages[1].is_primary === false &&
        savedImages[2].is_primary === false &&
        savedImages[0].position === 0,
      savedImages
    )

    check(
      "image alt text round-trips",
      savedImages?.[0]?.alt_text === "Front",
      savedImages?.[0]
    )

    const { data: savedVariants } = await owner.client
      .from("product_variants")
      .select("name, price_minor, stock_quantity, is_active, position")
      .eq("product_id", productId ?? "")
      .order("position")

    check(
      "variants keep their own price and stock",
      savedVariants?.length === 3 &&
        savedVariants[0].name === "Small" &&
        savedVariants[0].price_minor === 19900 &&
        savedVariants[1].price_minor === 21900 &&
        savedVariants[1].stock_quantity === 8,
      savedVariants
    )

    check(
      "an inactive variant is stored but flagged",
      savedVariants?.[2]?.is_active === false,
      savedVariants?.[2]
    )

    const { data: savedAddons } = await owner.client
      .from("product_addons")
      .select("name, price_minor, max_quantity, is_optional")
      .eq("product_id", productId ?? "")
      .order("position")

    check(
      "add-ons are stored and optional by default",
      savedAddons?.length === 2 &&
        savedAddons[0].name === "Gift wrapping" &&
        savedAddons[0].price_minor === 500 &&
        savedAddons[1].max_quantity === 2 &&
        savedAddons.every((addon) => addon.is_optional),
      savedAddons
    )

    // -----------------------------------------------------------------------
    // Reconciliation rather than duplication
    // -----------------------------------------------------------------------

    // Drop the second image, reorder nothing, change one variant's price and
    // remove an add-on. The ids of what remains must be stable.
    const { data: beforeIds } = await owner.client
      .from("product_variants")
      .select("id, name")
      .eq("product_id", productId ?? "")

    const { error: updateError } = await saveProduct(
      owner,
      productPayload({ price_minor: 20900 }),
      {
        images: [images[0], images[2]],
        variants: [
          {
            name: "Small",
            price_minor: 20900,
            stock_quantity: 2,
            is_active: true,
          },
          {
            name: "Large",
            price_minor: 21900,
            stock_quantity: 8,
            is_active: true,
          },
        ],
        addons: [addons[0]],
      }
    )

    check("re-saving succeeds", !updateError, { error: updateError?.message })

    const { data: afterImages } = await owner.client
      .from("product_images")
      .select("storage_path, position")
      .eq("product_id", productId ?? "")
      .order("position")

    check(
      "a removed image is deleted",
      afterImages?.length === 2 &&
        afterImages[0].storage_path.endsWith("one.png") &&
        afterImages[1].storage_path.endsWith("three.png"),
      afterImages
    )

    const { data: afterVariants } = await owner.client
      .from("product_variants")
      .select("id, name, price_minor, stock_quantity")
      .eq("product_id", productId ?? "")
      .order("position")

    check(
      "an omitted variant is deleted",
      afterVariants?.length === 2 &&
        !afterVariants.some((variant) => variant.name === "Retired"),
      afterVariants
    )

    check(
      "a surviving variant keeps its id and takes the new values",
      afterVariants?.[0]?.id ===
        beforeIds?.find((row) => row.name === "Small")?.id &&
        afterVariants?.[0]?.price_minor === 20900 &&
        afterVariants?.[0]?.stock_quantity === 2,
      { after: afterVariants?.[0], before: beforeIds }
    )

    const { data: afterAddons } = await owner.client
      .from("product_addons")
      .select("name")
      .eq("product_id", productId ?? "")

    check(
      "an omitted add-on is deleted",
      afterAddons?.length === 1 && afterAddons[0].name === "Gift wrapping",
      afterAddons
    )

    // The child tables are read through their own policies, not through the
    // product's. A missing policy there would leak every tenant's variants,
    // images and add-ons to any signed-in user — and this is the only suite
    // that would notice, because nothing else reads them as an outsider.
    const [
      { data: foreignImages },
      { data: foreignVariants },
      { data: foreignAddons },
    ] = await Promise.all([
      outsider.client
        .from("product_images")
        .select("id")
        .eq("product_id", productId ?? ""),
      outsider.client
        .from("product_variants")
        .select("id")
        .eq("product_id", productId ?? ""),
      outsider.client
        .from("product_addons")
        .select("id")
        .eq("product_id", productId ?? ""),
    ])

    check(
      "a non-member reads none of another workspace's product images",
      (foreignImages ?? []).length === 0,
      foreignImages
    )
    check(
      "a non-member reads none of another workspace's product variants",
      (foreignVariants ?? []).length === 0,
      foreignVariants
    )
    check(
      "a non-member reads none of another workspace's product add-ons",
      (foreignAddons ?? []).length === 0,
      foreignAddons
    )

    // Saving with nothing must clear every child, which is the case a naive
    // `not in (empty set)` gets wrong.
    const { error: clearError } = await saveProduct(owner, productPayload())

    const [
      { data: clearedImages },
      { data: clearedVariants },
      { data: clearedAddons },
    ] = await Promise.all([
      owner.client
        .from("product_images")
        .select("id")
        .eq("product_id", productId ?? ""),
      owner.client
        .from("product_variants")
        .select("id")
        .eq("product_id", productId ?? ""),
      owner.client
        .from("product_addons")
        .select("id")
        .eq("product_id", productId ?? ""),
    ])

    check(
      "saving with empty child arrays clears them all",
      !clearError &&
        clearedImages?.length === 0 &&
        clearedVariants?.length === 0 &&
        clearedAddons?.length === 0,
      {
        images: clearedImages?.length,
        variants: clearedVariants?.length,
        addons: clearedAddons?.length,
      }
    )

    const { data: stillProduct } = await owner.client
      .from("products")
      .select("id, title")
      .eq("id", productId ?? "")
      .maybeSingle()

    check(
      "clearing children does not delete the product itself",
      stillProduct?.id === productId,
      stillProduct
    )

    // -----------------------------------------------------------------------
    // One product per store
    // -----------------------------------------------------------------------

    const { data: allProducts } = await owner.client
      .from("products")
      .select("id")
      .eq("store_id", owner.storeId)

    check(
      "a store still has exactly one product after all those saves",
      allProducts?.length === 1,
      allProducts
    )

    // -----------------------------------------------------------------------
    // Two stores in one workspace keep independent products
    // -----------------------------------------------------------------------
    //
    // Note on scope: this suite drives the `save_product` RPC directly, so it
    // covers the database function but not the storage cleanup in the
    // `saveProduct` server action. What is asserted here is that each store
    // keeps its own product and image rows; the action's storage-object scoping
    // is verified through the form instead, because importing a "use server"
    // module into a plain Node test would pull in next/headers.

    // Inserted with the service role: this test is about scoping, not about the
    // store quota, and the Free plan allows only one store.
    const { data: secondStore, error: secondStoreError } = await admin
      .from("stores")
      .insert({
        workspace_id: owner.workspaceId,
        name: "Second Store",
        subdomain: `second-${RUN_ID}`,
        currency: "BDT",
        created_by: owner.userId,
      })
      .select()
      .single()

    if (secondStoreError || !secondStore) {
      throw new Error(
        `could not create second store: ${secondStoreError?.message}`
      )
    }

    const secondPath = `${owner.workspaceId}/${secondStore.id}/other-store.png`

    const { error: secondSaveError } = await saveProduct(
      owner,
      productPayload({ title: "Second product" }),
      { images: [{ storage_path: secondPath, alt_text: "Second" }] },
      { workspaceId: owner.workspaceId, storeId: secondStore.id }
    )

    check("a second store can save its own product", !secondSaveError, {
      error: secondSaveError?.message,
    })

    // Re-save the first store, replacing its images.
    await saveProduct(owner, productPayload({ title: "First product again" }), {
      images: [
        {
          storage_path: `${owner.workspaceId}/${owner.storeId}/first-again.png`,
          alt_text: "First",
        },
      ],
    })

    const { data: rowsAfter } = await admin
      .from("product_images")
      .select("storage_path")
      .eq("workspace_id", owner.workspaceId)

    check(
      "each store keeps its own image rows when the other is re-saved",
      rowsAfter?.length === 2 &&
        rowsAfter.some((row) => row.storage_path === secondPath),
      rowsAfter
    )

    const { data: secondProduct } = await admin
      .from("products")
      .select("title")
      .eq("store_id", secondStore.id)
      .single()

    check(
      "re-saving one store does not touch the other store's product",
      secondProduct?.title === "Second product",
      secondProduct
    )

    // -----------------------------------------------------------------------
    // Authorization
    // -----------------------------------------------------------------------

    await admin.from("workspace_memberships").insert({
      workspace_id: owner.workspaceId,
      user_id: staff!.userId,
      role: "STAFF",
      status: "ACTIVE",
    })

    const ownerTarget = {
      workspaceId: owner.workspaceId,
      storeId: owner.storeId,
    }

    // Captured rather than hardcoded, so the assertion cannot drift out of sync
    // with whatever the previous successful save left behind.
    const { data: beforeRefused } = await admin
      .from("products")
      .select("title, price_minor")
      .eq("id", productId ?? "")
      .single()

    const { error: staffError } = await saveProduct(
      staff,
      productPayload(),
      {},
      ownerTarget
    )

    check("STAFF cannot edit the product", staffError?.code === "42501", {
      code: staffError?.code,
      message: staffError?.message,
    })

    const { error: outsiderError } = await saveProduct(
      outsider,
      productPayload(),
      {},
      ownerTarget
    )

    check(
      "a non-member cannot edit another workspace's product",
      outsiderError?.code === "42501",
      { code: outsiderError?.code, message: outsiderError?.message }
    )

    // Neither attempt should have changed the owner's product.
    const { data: unchanged } = await admin
      .from("products")
      .select("title, price_minor")
      .eq("id", productId ?? "")
      .single()

    check(
      "refused saves changed nothing",
      unchanged?.price_minor === beforeRefused?.price_minor &&
        unchanged?.title === beforeRefused?.title,
      { before: beforeRefused, after: unchanged }
    )

    // A member of one workspace must not be able to write against another
    // workspace's store, even with their own workspace id.
    const { error: crossStoreError } = await outsider.client.rpc(
      "save_product",
      {
        target_workspace_id: outsider.workspaceId,
        target_store_id: owner.storeId,
        product_data: productPayload({ title: "Hijacked" }),
      }
    )

    check(
      "a store from another workspace is rejected",
      crossStoreError?.code === "P0010",
      { code: crossStoreError?.code, message: crossStoreError?.message }
    )

    const { error: noTitleError } = await saveProduct(
      owner,
      productPayload({ title: "   " })
    )

    check(
      "a product with no name is rejected",
      noTitleError?.code === "22023",
      { code: noTitleError?.code, message: noTitleError?.message }
    )

    // -----------------------------------------------------------------------
    // Media accounting
    // -----------------------------------------------------------------------
    //
    // Objects live in the R2 media bucket, which this suite cannot reach - it has
    // no Worker context, so there is no binding and no way to upload. The half
    // that belongs in the database is here: the plan's storage is summed from the
    // sizes recorded against the rows, a size is scoped to its own workspace, and
    // a save records the measured size it is handed.
    //
    // The bucket's own rules are exercised against `cf:preview`, which is the
    // only place the binding exists - see DEPLOYING.md.

    const MEASURED_BYTES = 120_000

    const { error: measuredError } = await saveProduct(
      owner,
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

    check("a save records the size it was given", !measuredError, {
      error: measuredError?.message,
    })

    const { data: recorded } = await admin
      .from("product_images")
      .select("byte_size")
      .eq("storage_path", `${owner.workspaceId}/${owner.storeId}/measured.png`)
      .maybeSingle()

    check(
      "the measured size is stored on the row",
      recorded?.byte_size === MEASURED_BYTES,
      recorded
    )

    // Summed from the rows, which is what the plan's allowance is enforced
    // against. The second store's image was saved without a size, so this is one
    // number and not a coincidence.
    const { data: usedBytes } = await owner.client.rpc("workspace_storage_bytes", {
      target_workspace_id: owner.workspaceId,
    })

    check(
      "a workspace's usage is the sum of its recorded image sizes",
      usedBytes === MEASURED_BYTES,
      usedBytes
    )

    const { data: foreignUsage } = await owner.client.rpc(
      "workspace_storage_bytes",
      { target_workspace_id: outsider.workspaceId }
    )

    check(
      "another workspace's images are not counted",
      foreignUsage === 0,
      foreignUsage
    )

    // The membership guard is inside the function, so a non-member gets nothing
    // rather than somebody else's number.
    const { data: leakedUsage } = await outsider.client.rpc(
      "workspace_storage_bytes",
      { target_workspace_id: owner.workspaceId }
    )

    check(
      "a non-member cannot read another workspace's usage",
      leakedUsage === 0,
      leakedUsage
    )

    // A negative size would reduce the workspace's measured usage, so it is
    // floored rather than stored. A direct RPC caller is the only way to send one,
    // which is exactly the caller this guards against.
    await saveProduct(owner, productPayload({ title: "Floored" }), {
      images: [
        {
          storage_path: `${owner.workspaceId}/${owner.storeId}/negative.png`,
          alt_text: "",
          byte_size: -1,
        },
      ],
    })

    const { data: floored } = await admin
      .from("product_images")
      .select("byte_size")
      .eq("storage_path", `${owner.workspaceId}/${owner.storeId}/negative.png`)
      .maybeSingle()

    check("a negative size is recorded as zero", floored?.byte_size === 0, floored)
  } finally {
    // No media to clean up: every path this suite writes is a database row that
    // names an object nobody uploaded, and deleting a workspace cascades those
    // rows. The bucket is emptied by the app's own delete paths, not by a test.
    for (const fixture of [owner, staff, outsider]) {
      if (fixture) {
        const { data: workspaces } = await admin
          .from("workspaces")
          .select("id")
          .eq("created_by", fixture.userId)

        for (const workspace of workspaces ?? []) {
          await admin.from("workspaces").delete().eq("id", workspace.id)
        }

        await admin.auth.admin.deleteUser(fixture.userId)
      }
    }
  }

  console.log()
  finish("product")
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
