import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { mapProductRow, productRecordSchema } from "../product-payload";
import { ALL_PERMISSIONS } from "../../../permissions/rbac";

function localEnvironment() {
  const url = process.env.AGROHUB_LOCAL_SUPABASE_URL;
  const publishableKey = process.env.AGROHUB_LOCAL_SUPABASE_PUBLISHABLE_KEY;
  const serviceRoleKey = process.env.AGROHUB_LOCAL_SUPABASE_SERVICE_ROLE_KEY;
  assert.ok(url && publishableKey && serviceRoleKey, "Run this test with npm run test:products:rls to load local keys.");
  const hostname = new URL(url).hostname;
  assert.ok(["localhost", "127.0.0.1", "::1"].includes(hostname), "RLS integration tests must only run against local Supabase.");
  return { url, publishableKey, serviceRoleKey };
}

const { url, publishableKey, serviceRoleKey } = localEnvironment();
const adminClient = createClient(url, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const userIds: string[] = [];
const roleIds: string[] = [];
const productIds: string[] = [];
const warehouseIds: string[] = [];
const storagePaths: string[] = [];
const auditIds: string[] = [];
const clients = new Map<string, SupabaseClient>();
const runId = randomUUID();

async function createRoleSession(roleId: string, status = "Active") {
  const email = `rls-${roleId}-${randomUUID()}@example.test`;
  const password = `Local-${randomUUID()}-Aa1!`;
  const { data, error } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  assert.ifError(error);
  const userId = data.user.id;
  userIds.push(userId);

  const { error: profileError } = await adminClient.from("users").insert({
    id: userId,
    email,
    full_name: `RLS test ${roleId}`,
    role_id: roleId,
    status,
    department: "Testing",
    branch: "Nairobi",
  });
  assert.ifError(profileError);

  const client = createClient(url, publishableKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { error: signInError } = await client.auth.signInWithPassword({ email, password });
  assert.ifError(signInError);
  clients.set(roleId, client);
  return client;
}

async function insertProduct(client: SupabaseClient, label: string) {
  const id = `RLS-${label}-${randomUUID()}`;
  const { data, error } = await client.from("products").insert({
    id,
    name: `RLS verification ${label}`,
    category: "Fresh Vegetables",
    unit: "kilograms",
    description: "Temporary local RLS integration record.",
    image_url: null,
    batch_tracked: true,
    expiry_tracked: true,
    reorder_point: 5,
    retail_price_kes: 140,
    online_price_kes: 135,
    wholesale_price_kes: 110,
    institutional_price_kes: 100,
    last_supplier_cost_kes: 80,
    status: "Active",
  }).select("*").single();
  assert.ifError(error);
  assert.ok(data);
  productIds.push(data.id);
  return data;
}

async function cleanup() {
  if (storagePaths.length) await adminClient.storage.from("product-images").remove(storagePaths);
  await adminClient.from("stock_batches").delete().in("product_id", productIds);
  await adminClient.from("product_price_history").delete().in("product_id", productIds);
  await adminClient.from("products").delete().in("id", productIds);
  if (auditIds.length) await adminClient.from("audit_logs").delete().in("id", auditIds);
  await adminClient.from("warehouses").delete().in("id", warehouseIds);
  for (const id of userIds) await adminClient.auth.admin.deleteUser(id);
  if (roleIds.length) await adminClient.from("roles").delete().in("id", roleIds);
  for (const client of clients.values()) await client.auth.signOut();
}

async function run() {
  try {
    const administrator = await createRoleSession("administrator");
    const roleIdsToCertify = [
      "administrator", "business_owner", "manager", "procurement_officer",
      "finance_officer", "storekeeper", "logistics_officer", "sales_representative", "viewer",
    ];
    const roleSessions = new Map<string, SupabaseClient>([["administrator", administrator]]);
    for (const roleId of roleIdsToCertify.slice(1)) roleSessions.set(roleId, await createRoleSession(roleId));
    const procurement = roleSessions.get("procurement_officer")!;
    const storekeeper = roleSessions.get("storekeeper")!;
    const viewer = roleSessions.get("viewer")!;

    const { data: databasePermissions, error: permissionsError } = await adminClient
      .from("permissions")
      .select("key");
    assert.ifError(permissionsError);
    assert.deepEqual(
      (databasePermissions ?? []).map(({ key }) => key).sort(),
      ALL_PERMISSIONS.map(({ key }) => key).sort(),
      "TypeScript and database permission catalogues should match exactly.",
    );
    const restrictedRoleId = `rls_no_inventory_${runId.replaceAll("-", "")}`;
    const { error: roleError } = await adminClient.from("roles").insert({
      id: restrictedRoleId,
      name: `RLS no inventory ${runId}`,
      description: "Temporary local RLS integration role.",
      is_system: false,
    });
    assert.ifError(roleError);
    roleIds.push(restrictedRoleId);
    const { error: grantsError } = await adminClient.from("role_permissions").insert({
      role_id: restrictedRoleId,
      permission_key: "products.view",
    });
    assert.ifError(grantsError);
    const restrictedInventory = await createRoleSession(restrictedRoleId);
    const inactive = await createRoleSession("viewer", "Disabled");

    const adminProduct = await insertProduct(administrator, "administrator");
    const procurementProduct = await insertProduct(procurement, "procurement");

    const { data: rolePermissions, error: rolePermissionsError } = await adminClient
      .from("role_permissions")
      .select("role_id,permission_key")
      .in("role_id", roleIdsToCertify);
    assert.ifError(rolePermissionsError);
    const permissionSetByRole = new Map<string, Set<string>>();
    for (const { role_id: roleId, permission_key: permissionKey } of rolePermissions ?? []) {
      const set = permissionSetByRole.get(roleId) ?? new Set<string>();
      set.add(permissionKey);
      permissionSetByRole.set(roleId, set);
    }
    const { data: adminAuth } = await administrator.auth.getUser();
    assert.ok(adminAuth.user);
    const adminImagePath = `${adminAuth.user.id}/${randomUUID()}.png`;
    const { error: adminImageUploadError } = await administrator.storage.from("product-images").upload(
      adminImagePath, new Blob(["admin image"], { type: "image/png" }), { contentType: "image/png" },
    );
    assert.ifError(adminImageUploadError);
    storagePaths.push(adminImagePath);

    for (const roleId of roleIdsToCertify) {
      const client = roleSessions.get(roleId)!;
      const permissions = permissionSetByRole.get(roleId) ?? new Set<string>();
      const { data: visibleRows, error: visibleRowsError } = await client
        .from("products").select("id").eq("id", adminProduct.id);
      assert.ifError(visibleRowsError);
      assert.equal(visibleRows?.length === 1, permissions.has("products.view"), `${roleId}: products.view should match RLS visibility.`);

      const insertedId = `RLS-${roleId}-${randomUUID()}`;
      const { data: insertedRows, error: insertError } = await client.from("products").insert({
        id: insertedId,
        name: `RLS role matrix ${roleId}`,
        category: "Fresh Vegetables",
        unit: "kilograms",
        description: "Temporary local role matrix record.",
        retail_price_kes: 140,
        online_price_kes: 135,
        wholesale_price_kes: 110,
        institutional_price_kes: 100,
        last_supplier_cost_kes: 80,
      }).select("id");
      assert.equal(!insertError, permissions.has("products.create"), `${roleId}: products.create should match RLS insert access.`);
      if (insertedRows?.[0]) productIds.push(insertedRows[0].id);

      const { data: updatedRows, error: updateError } = await client
        .from("products").update({ description: `RLS role matrix update ${roleId}` })
        .eq("id", adminProduct.id).select("id");
      assert.ifError(updateError);
      assert.equal(updatedRows?.length === 1, permissions.has("products.edit"), `${roleId}: products.edit should match RLS update access.`);

      const imagePath = `${(await client.auth.getUser()).data.user!.id}/${randomUUID()}.png`;
      const { error: imageUploadError } = await client.storage.from("product-images").upload(
        imagePath, new Blob(["test image"], { type: "image/png" }), { contentType: "image/png" },
      );
      const canManageImages = permissions.has("products.create") || permissions.has("products.edit");
      assert.equal(!imageUploadError, canManageImages, `${roleId}: product image uploads should match create/edit permissions.`);
      if (!imageUploadError) {
        storagePaths.push(imagePath);
        const { error: ownImageDeleteError } = await client.storage.from("product-images").remove([imagePath]);
        assert.ifError(ownImageDeleteError);
      }

      const { data: foreignImageDeleteRows, error: foreignImageDeleteError } = await client.storage.from("product-images").remove([adminImagePath]);
      assert.ifError(foreignImageDeleteError);
      assert.equal(foreignImageDeleteRows?.length ?? 0, 0, `${roleId}: users cannot remove another operator's image.`);
    }

    const { data: viewerUser } = await viewer.auth.getUser();
    assert.ok(viewerUser.user);
    const { data: selfRoleChange, error: selfRoleChangeError } = await viewer
      .from("users").update({ role_id: "administrator" }).eq("id", viewerUser.user.id).select("id");
    assert.ok(selfRoleChangeError || (selfRoleChange?.length ?? 0) === 0, "Users cannot assign themselves a role through direct table writes.");

    const viewerPermission = (rolePermissions ?? []).find(({ role_id }) => role_id === "viewer");
    assert.ok(viewerPermission, "Viewer should have at least one seeded permission for the direct-write check.");
    const { data: permissionChange, error: permissionChangeError } = await viewer
      .from("role_permissions")
      .update({ permission_key: "products.delete" })
      .eq("role_id", viewerPermission.role_id)
      .eq("permission_key", viewerPermission.permission_key)
      .select("role_id");
    if (permissionChange?.length) {
      await adminClient.from("role_permissions").delete().eq("role_id", "viewer").eq("permission_key", "products.delete");
      await adminClient.from("role_permissions").insert({ role_id: "viewer", permission_key: viewerPermission.permission_key });
    }
    assert.ok(permissionChangeError || (permissionChange?.length ?? 0) === 0, "Authenticated users cannot directly edit role permissions.");

    const auditId = `RLS-${runId}`;
    auditIds.push(auditId);
    const { error: auditInsertError } = await viewer.from("audit_logs").insert({
      id: auditId,
      actor_id: viewerUser.user.id,
      actor_name: "RLS test",
      actor_role: "Viewer",
      entity_type: "User",
      entity_id: viewerUser.user.id,
      action: "rls.test.forged_audit",
    });
    assert.ok(auditInsertError, "Authenticated users cannot directly forge audit records.");

    const { data: history, error: historyError } = await procurement
      .from("product_price_history")
      .select("product_id,price_type,previous_price_kes,new_price_kes,changed_by,changed_at,reason")
      .eq("product_id", procurementProduct.id)
      .order("changed_at", { ascending: false });
    assert.ifError(historyError);
    assert.equal(history?.length, 5, "Product creation should expose the five trigger-written price baselines.");

    const { data: warehouse, error: warehouseError } = await adminClient
      .from("warehouses")
      .insert({
        id: `RLS-${runId}`,
        name: "RLS verification warehouse",
        code: `RLS-${runId}`,
        zone_type: "Ambient Dry Bulk",
      })
      .select("id")
      .single();
    assert.ifError(warehouseError);
    assert.ok(warehouse);
    warehouseIds.push(warehouse.id);

    const { error: stockInsertError } = await adminClient.from("stock_batches").insert({
      id: `RLS-${runId}`,
      batch_number: `RLS-${runId}`,
      product_id: adminProduct.id,
      warehouse_id: warehouse.id,
      bin_code: "RLS-TEST",
      received_date: new Date().toISOString().slice(0, 10),
      unit_cost_kes: 80,
      available_qty: 12,
      reserved_qty: 2,
    });
    assert.ifError(stockInsertError);

    const { data: visibleStock, error: visibleStockError } = await administrator
      .from("stock_batches")
      .select("product_id,available_qty,reserved_qty")
      .eq("product_id", adminProduct.id);
    assert.ifError(visibleStockError);
    assert.equal(visibleStock?.length, 1, "Inventory permission should expose stock batches to administrators.");

    const { data: visibleProduct, error: visibleProductError } = await restrictedInventory
      .from("products")
      .select("id")
      .eq("id", adminProduct.id);
    assert.ifError(visibleProductError);
    assert.equal(visibleProduct?.length, 1, "Product-view permission should expose the product row.");

    const { data: hiddenStock, error: hiddenStockError } = await restrictedInventory
      .from("stock_batches")
      .select("id")
      .eq("product_id", adminProduct.id);
    assert.ifError(hiddenStockError);
    assert.equal(hiddenStock?.length, 0, "RLS should hide inventory from roles without inventory.view.");

    const { error: viewerInsertError } = await viewer.from("products").insert({
      id: `RLS-viewer-${runId}`,
      name: "RLS denied viewer insert",
      category: "Fresh Vegetables",
      unit: "kilograms",
      retail_price_kes: 100,
      online_price_kes: 100,
      wholesale_price_kes: 100,
      institutional_price_kes: 100,
      last_supplier_cost_kes: 50,
    });
    assert.ok(viewerInsertError, "RLS should reject product creation by a Viewer.");

    const { data: updatedByStorekeeper, error: storekeeperUpdateError } = await storekeeper
      .from("products")
      .update({ name: "RLS unauthorized update" })
      .eq("id", adminProduct.id)
      .select("id");
    assert.ifError(storekeeperUpdateError);
    assert.equal(updatedByStorekeeper?.length, 0, "RLS should prevent a Storekeeper from updating products.");

    const { data: inactiveVisible, error: inactiveReadError } = await inactive
      .from("products")
      .select("id")
      .eq("id", adminProduct.id);
    assert.ifError(inactiveReadError);
    assert.equal(inactiveVisible?.length, 0, "Inactive profiles should not read products through the Data API.");

    const { data: hydratedRow, error: rowError } = await procurement
      .from("products")
      .select("*")
      .eq("id", procurementProduct.id)
      .single();
    assert.ifError(rowError);
    assert.ok(hydratedRow);
    const { data: stock, error: stockError } = await procurement
      .from("stock_batches")
      .select("product_id,available_qty,reserved_qty")
      .eq("product_id", procurementProduct.id);
    assert.ifError(stockError);
    const mapped = mapProductRow(hydratedRow, history ?? [], {
      availableQty: (stock ?? []).reduce((sum, row) => sum + Number(row.available_qty ?? 0), 0),
      reservedQty: (stock ?? []).reduce((sum, row) => sum + Number(row.reserved_qty ?? 0), 0),
      incomingQty: 0,
    });
    assert.equal(productRecordSchema.safeParse(mapped).success, true, "Persisted core and supplementary data should map to the API record shape.");

    console.log("Product CRUD and authenticated RLS integration checks passed.");
  } finally {
    await cleanup();
  }
}

void run().catch((error: unknown) => {
  console.error("Product CRUD RLS integration checks failed.", error);
  process.exitCode = 1;
});
