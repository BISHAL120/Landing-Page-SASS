/**
 * Cross-workspace tenant boundaries for stores, products/children, orders and
 * media keys under the non-owner runtime role.
 *
 * Complements the per-domain suites with forged-GUC claim checks, public-actor
 * direct reads, a mutation sweep across the commerce tables and the media-key
 * ownership guard in save_product.
 */
import {
  attempt,
  createChecker,
  createStoreFor,
  createWorkspaceFor,
  seedUser,
  withIsolationDb,
  type HarnessClient,
  type IsolationDb,
} from "./harness.ts"
import {
  getOrderDetailFromDb,
  listOrdersFromDb,
} from "../../lib/commerce/repository.ts"

const { check, finish } = createChecker()

const PRODUCT_PAYLOAD = {
  title: "Boundary Product",
  summary: "Tenant boundary test",
  description: "Owned by workspace A.",
  price_minor: 5000,
  availability: "AVAILABLE",
  track_inventory: true,
  stock_quantity: 5,
  allow_backorder: false,
  requires_shipping: true,
}

async function countTable(
  client: HarnessClient,
  sql: string,
  params: unknown[]
): Promise<number> {
  const result = await client.query(
    `select count(*)::int as count from (${sql}) as rows`,
    params
  )
  return Number((result.rows[0] as { count?: number } | undefined)?.count ?? 0)
}

withIsolationDb(async (db: IsolationDb) => {
  const userA = await seedUser(db, {
    email: "boundary-owner-a@example.com",
    fullName: "Boundary Owner A",
  })
  const userB = await seedUser(db, {
    email: "boundary-owner-b@example.com",
    fullName: "Boundary Owner B",
  })

  const workspaceA = await createWorkspaceFor(db, {
    userId: userA.id,
    name: "Boundary A",
    slug: "boundary-a",
  })
  const workspaceB = await createWorkspaceFor(db, {
    userId: userB.id,
    name: "Boundary B",
    slug: "boundary-b",
  })

  const storeA = await createStoreFor(db, {
    userId: userA.id,
    workspaceId: workspaceA.id,
    name: "Store A",
    subdomain: "boundary-store-a",
    currency: "BDT",
  })
  const storeB = await createStoreFor(db, {
    userId: userB.id,
    workspaceId: workspaceB.id,
    name: "Store B",
    subdomain: "boundary-store-b",
    currency: "BDT",
  })

  await db.service(async (client) => {
    await client.query(
      "update public.stores set status = 'PUBLISHED' where id = $1",
      [storeA.id]
    )
  })

  const ownImagePath = `${workspaceA.id}/${storeA.id}/main.png`
  const savedProduct = await attempt(() =>
    db.user(userA.id, workspaceA.id, async (client) => {
      const result = await client.query(
        `select public.save_product(
           $1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb
         ) as id`,
        [
          workspaceA.id,
          storeA.id,
          JSON.stringify(PRODUCT_PAYLOAD),
          JSON.stringify([
            { name: "Default", price_minor: 5000, stock_quantity: 5, is_active: true },
          ]),
          JSON.stringify([{ name: "Gift wrap", price_minor: 100 }]),
          JSON.stringify([{ storage_path: ownImagePath, alt_text: "Main" }]),
        ]
      )
      return (result.rows[0] as { id: string }).id
    })
  )

  if (!savedProduct.ok) {
    throw new Error(`workspace A product save failed: ${savedProduct.message}`)
  }

  const productId = savedProduct.value
  const variantId = await db.scalar<string>(
    "select id::text from public.product_variants where product_id = $1 limit 1",
    [productId]
  )

  const order = await db.service(async (client) => {
    const result = await client.query(
      "select * from public.create_order($1, 1, $2::jsonb, $3, $4)",
      [
        storeA.id,
        JSON.stringify({
          email: "boundary-shopper@example.com",
          name: "Boundary Shopper",
          phone: "+8801712345678",
          consent: { marketing: false },
        }),
        variantId,
        "boundary-order-a",
      ]
    )
    return result.rows[0] as { id: string; status: string; total_minor: number }
  })

  const paymentAttempt = await db.service(async (client) => {
    const result = await client.query(
      "select * from public.create_payment_attempt($1, $2, $3, null, null, null)",
      [order.id, "uddoktapay", "boundary-attempt-a"]
    )
    return result.rows[0] as { id: string }
  })

  // -------------------------------------------------------------------------
  // Control: the owning workspace and a valid own-workspace image key work
  // -------------------------------------------------------------------------
  const ownImageCount = await db.user(
    userA.id,
    workspaceA.id,
    (client) =>
      countTable(
        client,
        "select id from public.product_images where storage_path = $1",
        [ownImagePath]
      )
  )
  check(
    "a valid own-workspace image key is saved and visible to its owner",
    ownImageCount === 1,
    { savedProduct, ownImageCount }
  )

  // -------------------------------------------------------------------------
  // Cross-workspace reads: normal and forged workspace claims
  // -------------------------------------------------------------------------
  const crossReads = (workspaceId: string) =>
    db.user(userB.id, workspaceId, async (client) => ({
      stores: await countTable(
        client,
        "select id from public.stores where id = $1",
        [storeA.id]
      ),
      settings: await countTable(
        client,
        "select store_id from public.store_settings where store_id = $1",
        [storeA.id]
      ),
      products: await countTable(
        client,
        "select id from public.products where id = $1",
        [productId]
      ),
      images: await countTable(
        client,
        "select id from public.product_images where product_id = $1",
        [productId]
      ),
      variants: await countTable(
        client,
        "select id from public.product_variants where product_id = $1",
        [productId]
      ),
      addons: await countTable(
        client,
        "select id from public.product_addons where product_id = $1",
        [productId]
      ),
      orders: await countTable(
        client,
        "select id from public.orders where id = $1",
        [order.id]
      ),
      orderItems: await countTable(
        client,
        "select id from public.order_items where order_id = $1",
        [order.id]
      ),
      orderHistory: await countTable(
        client,
        "select id from public.order_status_history where order_id = $1",
        [order.id]
      ),
      attempts: await countTable(
        client,
        "select id from public.payment_attempts where id = $1",
        [paymentAttempt.id]
      ),
      customers: await countTable(
        client,
        "select id from public.customers where workspace_id = $1",
        [workspaceA.id]
      ),
    }))

  const normalReads = await crossReads(workspaceB.id)
  const forgedReads = await crossReads(workspaceA.id)
  const allZero = (counts: Record<string, number>) =>
    Object.values(counts).every((value) => value === 0)
  check(
    "a non-member reads none of another workspace's store, product children, orders or customers",
    allZero(normalReads),
    normalReads
  )
  check(
    "forging the workspace claim to the victim workspace grants no cross-tenant reads",
    allZero(forgedReads),
    forgedReads
  )

  // -------------------------------------------------------------------------
  // Cross-workspace writes and deletes
  // -------------------------------------------------------------------------
  const mutation = await attempt(() =>
    db.user(userB.id, workspaceA.id, async (client) => {
      const storeUpdate = await client.query(
        "update public.stores set name = 'Hijacked' where id = $1",
        [storeA.id]
      )
      const settingsUpdate = await client.query(
        "update public.store_settings set cod_enabled = true where store_id = $1",
        [storeA.id]
      )
      const productUpdate = await client.query(
        "update public.products set title = 'Hijacked' where id = $1",
        [productId]
      )
      const imageUpdate = await client.query(
        "update public.product_images set alt_text = 'Hijacked' where product_id = $1",
        [productId]
      )
      const orderUpdate = await client.query(
        "update public.orders set status = 'PROCESSING' where id = $1",
        [order.id]
      )
      const storeDelete = await client.query(
        "delete from public.stores where id = $1",
        [storeA.id]
      )
      return [
        storeUpdate.rowCount ?? 0,
        settingsUpdate.rowCount ?? 0,
        productUpdate.rowCount ?? 0,
        imageUpdate.rowCount ?? 0,
        orderUpdate.rowCount ?? 0,
        storeDelete.rowCount ?? 0,
      ]
    })
  )

  const afterMutation = await db.service(async (client) => {
    const store = await client.query(
      "select name from public.stores where id = $1",
      [storeA.id]
    )
    const product = await client.query(
      "select title from public.products where id = $1",
      [productId]
    )
    const image = await client.query(
      "select alt_text from public.product_images where product_id = $1",
      [productId]
    )
    const orderRow = await client.query(
      "select status::text as status from public.orders where id = $1",
      [order.id]
    )
    return {
      storeName: (store.rows[0] as { name: string } | undefined)?.name,
      productTitle: (product.rows[0] as { title: string } | undefined)?.title,
      imageAlt: (image.rows[0] as { alt_text: string } | undefined)?.alt_text,
      orderStatus: (orderRow.rows[0] as { status: string } | undefined)?.status,
    }
  })

  check(
    "cross-workspace updates and deletes touch no row and leave victim data intact",
    afterMutation.storeName === "Store A" &&
      afterMutation.productTitle === "Boundary Product" &&
      afterMutation.imageAlt === "Main" &&
      afterMutation.orderStatus === "PENDING_PAYMENT" &&
      (!mutation.ok || mutation.value.every((count) => count === 0)),
    { mutation, afterMutation }
  )

  const directImageInsert = await attempt(() =>
    db.user(userB.id, workspaceA.id, async (client) => {
      await client.query(
        `insert into public.product_images
           (workspace_id, product_id, storage_path, alt_text)
         values ($1, $2, $3, 'forged')`,
        [workspaceA.id, productId, `${workspaceA.id}/${storeA.id}/forged.png`]
      )
    })
  )
  const imagesAfterInsert = await db.scalar<number>(
    "select count(*)::int from public.product_images where product_id = $1",
    [productId]
  )
  check(
    "a user actor cannot insert a product image row into another workspace's product",
    !directImageInsert.ok && imagesAfterInsert === 1,
    { directImageInsert, imagesAfterInsert }
  )

  // -------------------------------------------------------------------------
  // Media key tenant ownership in save_product
  // -------------------------------------------------------------------------
  const foreignImagePath = `${workspaceA.id}/${storeA.id}/stolen.png`
  const saveForeignImage = (path: string) =>
    attempt(() =>
      db.user(userB.id, workspaceB.id, async (client) => {
        const result = await client.query(
          `select public.save_product(
             $1, $2, $3::jsonb, '[]'::jsonb, '[]'::jsonb, $4::jsonb
           ) as id`,
          [
            workspaceB.id,
            storeB.id,
            JSON.stringify({ ...PRODUCT_PAYLOAD, title: "Image Boundary" }),
            JSON.stringify([{ storage_path: path, alt_text: "Stolen" }]),
          ]
        )
        return (result.rows[0] as { id: string }).id
      })
    )

  const foreignImage = await saveForeignImage(foreignImagePath)
  const invalidFirstSegment = await saveForeignImage(
    `not-a-uuid/${storeB.id}/x.png`
  )
  const traversalFirstSegment = await saveForeignImage(
    `../${workspaceB.id}/${storeB.id}/x.png`
  )
  const workspaceBProducts = await db.scalar<number>(
    "select count(*)::int from public.products where workspace_id = $1",
    [workspaceB.id]
  )
  check(
    "save_product rejects another workspace's media key and malformed traversal keys",
    !foreignImage.ok &&
      foreignImage.code === "42501" &&
      !invalidFirstSegment.ok &&
      invalidFirstSegment.code === "42501" &&
      !traversalFirstSegment.ok &&
      traversalFirstSegment.code === "42501" &&
      workspaceBProducts === 0,
    {
      foreignImage,
      invalidFirstSegment,
      traversalFirstSegment,
      workspaceBProducts,
    }
  )

  // -------------------------------------------------------------------------
  // Public actor and repository-level scoping
  // -------------------------------------------------------------------------
  const publicLeaks = await db.publicActor(async (client) => ({
    stores: await countTable(
      client,
      "select id from public.stores where id = $1",
      [storeA.id]
    ),
    products: await countTable(
      client,
      "select id from public.products where id = $1",
      [productId]
    ),
    images: await countTable(
      client,
      "select id from public.product_images where product_id = $1",
      [productId]
    ),
    orders: await countTable(
      client,
      "select id from public.orders where id = $1",
      [order.id]
    ),
    orderItems: await countTable(
      client,
      "select id from public.order_items where order_id = $1",
      [order.id]
    ),
    customers: await countTable(
      client,
      "select id from public.customers where workspace_id = $1",
      [workspaceA.id]
    ),
  }))
  check(
    "an anonymous actor reads none of the private tenant tables directly",
    allZero(publicLeaks),
    publicLeaks
  )

  const repositoryCross = await db.user(
    userB.id,
    workspaceA.id,
    async (client) => {
      const orders = await listOrdersFromDb(client, workspaceA.id)
      const detail = await getOrderDetailFromDb(client, workspaceA.id, order.id)
      return { total: orders.total, orders: orders.orders.length, detail }
    }
  )
  check(
    "repository order reads stay scoped even with a forged workspace claim",
    repositoryCross.total === 0 &&
      repositoryCross.orders === 0 &&
      repositoryCross.detail === null,
    repositoryCross
  )

  finish("tenant-boundaries")
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
