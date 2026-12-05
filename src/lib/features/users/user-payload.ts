import { z } from "zod";
import type { PermissionKey } from "@/types/domain/bos";

const profileFields = {
  fullName: z.string().trim().min(2).max(120).optional(),
  nickname: z.string().trim().max(60).optional(),
  department: z.string().trim().min(1).max(120).optional(),
  branch: z.string().trim().min(1).max(120).optional(),
  phone: z.string().trim().max(40).optional(),
};

export const inviteUserSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  nickname: z.string().trim().max(60).optional(),
  email: z.email().trim().toLowerCase(),
  roleId: z.string().trim().min(1).max(80),
  department: z.string().trim().min(1).max(120),
  branch: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(40).optional(),
}).strict();

export const profileUpdateSchema = z.object(profileFields).strict().refine(
  (value) => Object.values(value).some((item) => item !== undefined),
  "At least one profile field is required.",
);

export const userAdminUpdateSchema = z.object({
  ...profileFields,
  roleId: z.string().trim().min(1).max(80).optional(),
}).strict().refine(
  (value) => Object.values(value).some((item) => item !== undefined),
  "At least one profile field is required.",
);

export const userStatusSchema = z.object({
  status: z.enum(["Invited", "Active", "Suspended", "Disabled"]),
}).strict();

export const internalUserSchema = z.object({
  id: z.string().uuid(),
  email: z.email(),
  fullName: z.string(),
  nickname: z.string(),
  roleId: z.string(),
  roleName: z.string(),
  status: z.enum(["Invited", "Active", "Suspended", "Disabled"]),
  department: z.string(),
  branch: z.string(),
  phone: z.string(),
  lastActiveAt: z.string(),
  invitedBy: z.string(),
  avatarUrl: z.string().optional(),
  permissions: z.array(z.string().min(1)).transform((keys) => keys as PermissionKey[]).optional(),
}).strict();

export const internalUserListSchema = z.array(internalUserSchema);
