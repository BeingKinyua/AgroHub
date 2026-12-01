import assert from "node:assert/strict";
import {
  hasActionPermissions,
  resolveActionPermission,
} from "../../auth/action-permissions";
import { requestServerActionAuthorization } from "../../auth/action-client";

assert.equal(resolveActionPermission("user.invite")?.permissions[0], "administration.users.create");
assert.equal(
  resolveActionPermission("order.advance-status", { targetStatus: "Picking" })?.permissions[0],
  "fulfillment.manage",
);
assert.equal(
  resolveActionPermission("order.advance-status", { targetStatus: "Cancelled" })?.permissions[0],
  "orders.edit",
);
assert.equal(resolveActionPermission("order.advance-status", { targetStatus: "not-a-stage" }), null);
assert.equal(resolveActionPermission("unknown.operation"), null);

const invitationRequirement = resolveActionPermission("user.invite")!;
assert.equal(hasActionPermissions(invitationRequirement, ["administration.users.create"]), true);
assert.equal(hasActionPermissions(invitationRequirement, ["dashboard.view"]), false);
const forgedInvitationRequirement = resolveActionPermission("user.invite", {
  requiredPermission: "dashboard.view",
});
assert.equal(
  hasActionPermissions(forgedInvitationRequirement!, ["dashboard.view"]),
  false,
  "request-supplied permission cannot weaken the server rule",
);

const collectionRequirement = resolveActionPermission("procurement.confirm-collection", {
  isBulkReceipt: false,
})!;
assert.equal(hasActionPermissions(collectionRequirement, ["procurement.approve"]), true);
assert.equal(hasActionPermissions(collectionRequirement, ["dashboard.view"]), false);
assert.equal(
  resolveActionPermission("procurement.confirm-collection", { isBulkReceipt: true })?.permissions[0],
  "inventory.receive",
);

const unavailable = await requestServerActionAuthorization(async () => {
  throw new Error("network unavailable");
});
assert.equal(unavailable.ok, false);

const denied = await requestServerActionAuthorization(async () =>
  new Response(JSON.stringify({ error: "Forbidden" }), {
    status: 403,
    headers: { "Content-Type": "application/json" },
  }),
);
assert.equal(denied.ok, false);

const approved = await requestServerActionAuthorization(async () =>
  new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  }),
);
assert.equal(approved.ok, true);
