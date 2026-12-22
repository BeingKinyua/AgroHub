import assert from "node:assert/strict";
import { inviteUserSchema, profileUpdateSchema, userAdminUpdateSchema } from "../user-payload";

const invite = {
  fullName: "Amina Kinyua",
  nickname: "Amina",
  email: "amina@example.test",
  roleId: "procurement_officer",
  department: "Procurement",
  branch: "Nairobi HQ",
  phone: "+254700000000",
};

assert.equal(inviteUserSchema.safeParse(invite).success, true);
assert.equal(
  inviteUserSchema.safeParse({ ...invite, status: "Active" }).success,
  false,
  "an invite request cannot set its own account status",
);
assert.equal(
  profileUpdateSchema.safeParse({ fullName: "Updated Name", roleId: "administrator" }).success,
  false,
  "self-service profile changes cannot alter role",
);
assert.equal(
  profileUpdateSchema.safeParse({ department: "Operations", branch: "Nairobi", phone: "" }).success,
  true,
);
assert.equal(
  userAdminUpdateSchema.safeParse({ fullName: "Updated Name", roleId: "manager" }).success,
  true,
);
assert.equal(
  userAdminUpdateSchema.safeParse({ status: "Active" }).success,
  false,
  "account status changes use the dedicated status workflow",
);
