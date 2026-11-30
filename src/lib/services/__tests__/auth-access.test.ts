import assert from "node:assert/strict";
import {
  evaluateOperatorAccess,
  hasDatabasePermission,
} from "../../auth/identity-access";
import { hasPermission } from "../../permissions/rbac";

assert.deepEqual(evaluateOperatorAccess("Active"), { allowed: true });
assert.deepEqual(evaluateOperatorAccess(null), {
  allowed: false,
  reason: "missing-profile",
});
assert.deepEqual(evaluateOperatorAccess("Invited"), {
  allowed: false,
  reason: "inactive-profile",
});
assert.deepEqual(evaluateOperatorAccess("Suspended"), {
  allowed: false,
  reason: "inactive-profile",
});
assert.deepEqual(evaluateOperatorAccess("Disabled"), {
  allowed: false,
  reason: "inactive-profile",
});
assert.deepEqual(evaluateOperatorAccess("Unknown"), {
  allowed: false,
  reason: "inactive-profile",
});

assert.equal(hasDatabasePermission("orders.edit", ["orders.view", "orders.edit"]), true);
assert.equal(hasDatabasePermission("orders.approve", ["orders.view", "orders.edit"]), false);
assert.equal(
  hasPermission(
    {
      id: "auth-user-id",
      email: "operator@example.test",
      fullName: "Operator Example",
      nickname: "Operator",
      roleId: "administrator",
      roleName: "Administrator",
      status: "Active",
      department: "Operations",
      branch: "Nairobi",
      phone: "",
      lastActiveAt: "Not recorded",
      invitedBy: "Administrator",
      permissions: ["orders.view"],
    },
    "finance.view",
  ),
  false,
  "database-resolved permissions override static role permissions",
);
