import {
  InternalRoleId,
  InternalUser,
  PermissionKey,
  RoleDefinition,
} from '@/types/domain/bos';

export const ALL_PERMISSIONS: {
  key: PermissionKey;
  module: string;
  action: 'View' | 'Create' | 'Edit' | 'Delete' | 'Approve' | 'Export';
  description: string;
}[] = [
  { key: 'dashboard.view', module: 'Dashboard', action: 'View', description: 'Access operational command center' },
  { key: 'orders.view', module: 'Orders', action: 'View', description: 'View institutional and retail orders' },
  { key: 'orders.create', module: 'Orders', action: 'Create', description: 'Create new customer orders' },
  { key: 'orders.edit', module: 'Orders', action: 'Edit', description: 'Modify order quantities and schedules' },
  { key: 'orders.approve', module: 'Orders', action: 'Approve', description: 'Approve institutional credit or price overrides' },
  { key: 'orders.export', module: 'Orders', action: 'Export', description: 'Export order manifests and schedules' },
  { key: 'fulfillment.view', module: 'Fulfillment', action: 'View', description: 'View picking, packing, and staging queues' },
  { key: 'fulfillment.manage', module: 'Fulfillment', action: 'Edit', description: 'Advance orders through picking and packing' },
  { key: 'customers.view', module: 'Customers', action: 'View', description: 'View customers and institutional contracts' },
  { key: 'customers.create', module: 'Customers', action: 'Create', description: 'Onboard new customers and institutions' },
  { key: 'customers.edit', module: 'Customers', action: 'Edit', description: 'Update customer terms and contacts' },
  { key: 'products.view', module: 'Products', action: 'View', description: 'View product catalog and pricing tiers' },
  { key: 'products.create', module: 'Products', action: 'Create', description: 'Add new SKUs to the catalog' },
  { key: 'products.edit', module: 'Products', action: 'Edit', description: 'Edit multi-tier product prices and units' },
  { key: 'products.delete', module: 'Products', action: 'Delete', description: 'Permanently remove unreferenced products' },
  { key: 'inventory.view', module: 'Inventory', action: 'View', description: 'View warehouse stock, FEFO batches, and expiry' },
  { key: 'inventory.receive', module: 'Inventory', action: 'Create', description: 'Receive goods and post stock batches' },
  { key: 'inventory.adjust', module: 'Inventory', action: 'Edit', description: 'Record stock counts, wastage, and adjustments' },
  { key: 'inventory.transfer', module: 'Inventory', action: 'Edit', description: 'Transfer stock across warehouse zones' },
  { key: 'procurement.view', module: 'Procurement', action: 'View', description: 'View purchase requests, POs, and GRNs' },
  { key: 'procurement.create', module: 'Procurement', action: 'Create', description: 'Raise purchase requests and purchase orders' },
  { key: 'procurement.approve', module: 'Procurement', action: 'Approve', description: 'Approve purchase orders and supplier spend' },
  { key: 'suppliers.view', module: 'Suppliers', action: 'View', description: 'View supplier directory and price history' },
  { key: 'suppliers.create', module: 'Suppliers', action: 'Create', description: 'Register new farm cooperatives and vendors' },
  { key: 'suppliers.edit', module: 'Suppliers', action: 'Edit', description: 'Update supplier lead times and price lists' },
  { key: 'suppliers.approve', module: 'Suppliers', action: 'Approve', description: 'Approve new suppliers, price revisions, and contracts' },
  { key: 'suppliers.suspend', module: 'Suppliers', action: 'Edit', description: 'Suspend or reactivate vendor accounts' },
  { key: 'deliveries.view', module: 'Deliveries', action: 'View', description: 'View delivery runs, routes, and POD status' },
  { key: 'deliveries.assign', module: 'Deliveries', action: 'Edit', description: 'Assign drivers and vehicles to routes' },
  { key: 'deliveries.dispatch', module: 'Deliveries', action: 'Approve', description: 'Confirm dispatch and capture Proof of Delivery' },
  { key: 'fleet.view', module: 'Fleet', action: 'View', description: 'View vehicles, drivers, and delivery assets' },
  { key: 'fleet.manage', module: 'Fleet', action: 'Edit', description: 'Register, assign, and maintain fleet vehicles and drivers' },
  { key: 'finance.view', module: 'Finance', action: 'View', description: 'View AR, AP, invoices, and financial ledgers' },
  { key: 'finance.issue_invoice', module: 'Finance', action: 'Create', description: 'Issue invoices for verified deliveries' },
  { key: 'finance.record_payment', module: 'Finance', action: 'Create', description: 'Record customer receipts and supplier payments' },
  { key: 'finance.allocate_payment', module: 'Finance', action: 'Edit', description: 'Allocate payments against open invoices' },
  { key: 'finance.reconcile', module: 'Finance', action: 'Approve', description: 'Reconcile M-Pesa and bank statements' },
  { key: 'crm.view', module: 'CRM', action: 'View', description: 'View institutional contacts, tickets, and renewals' },
  { key: 'crm.manage', module: 'CRM', action: 'Edit', description: 'Log follow-ups, resolve complaints, manage contracts' },
  { key: 'reports.view', module: 'Reports', action: 'View', description: 'View operational and financial analytics' },
  { key: 'reports.export', module: 'Reports', action: 'Export', description: 'Export analytical reports to CSV' },
  { key: 'approvals.view', module: 'Approvals', action: 'View', description: 'Access centralized approval inbox' },
  { key: 'approvals.approve', module: 'Approvals', action: 'Approve', description: 'Approve or reject governed operational requests' },
  { key: 'documents.view', module: 'Documents', action: 'View', description: 'View invoices, GRNs, PODs, and certificates' },
  { key: 'documents.manage', module: 'Documents', action: 'Create', description: 'Upload and verify operational documents' },
  { key: 'administration.users.view', module: 'Administration', action: 'View', description: 'View internal employee directory' },
  { key: 'administration.users.create', module: 'Administration', action: 'Create', description: 'Invite new internal members' },
  { key: 'administration.users.edit', module: 'Administration', action: 'Edit', description: 'Activate, suspend, or disable user accounts' },
  { key: 'administration.roles.view', module: 'Administration', action: 'View', description: 'View RBAC roles and permission mappings' },
  { key: 'administration.roles.manage', module: 'Administration', action: 'Edit', description: 'Modify role permissions and create roles' },
  { key: 'audit.view', module: 'Audit Logs', action: 'View', description: 'Inspect immutable system audit trail' },
];

export const DEFAULT_ROLES: RoleDefinition[] = [
  {
    id: 'business_owner',
    name: 'Business Owner / Executive',
    description: 'Business-wide visibility, financial oversight, approvals, and governance reporting.',
    defaultFocus: 'Executive Margin, Cash Flow & Governance Overview',
    lastModified: '2026-11-27',
    permissions: [
      'dashboard.view','orders.view','orders.approve','orders.export','fulfillment.view',
      'customers.view','products.view','inventory.view','procurement.view','procurement.approve',
      'suppliers.view','suppliers.approve','suppliers.suspend','deliveries.view','fleet.view',
      'fleet.manage','finance.view','finance.reconcile','crm.view','reports.view','reports.export',
      'approvals.view','approvals.approve','documents.view','administration.users.view',
      'administration.roles.view','audit.view',
    ],
  },
  {
    id: 'manager',
    name: 'Manager',
    description: 'Cross-functional operational leadership across orders, procurement, inventory, fulfillment, logistics, and approvals.',
    defaultFocus: 'Fulfillment SLA, FEFO Risk & Dispatch Control',
    lastModified: '2026-11-27',
    permissions: [
      'dashboard.view','orders.view','orders.create','orders.edit','orders.approve','orders.export',
      'fulfillment.view','fulfillment.manage','customers.view','products.view','products.edit',
      'inventory.view','inventory.receive','inventory.adjust','inventory.transfer','procurement.view',
      'procurement.create','procurement.approve','suppliers.view','suppliers.edit','suppliers.approve',
      'suppliers.suspend','deliveries.view','deliveries.assign','deliveries.dispatch','fleet.view',
      'fleet.manage','crm.view','crm.manage','reports.view','reports.export','approvals.view',
      'approvals.approve','documents.view','documents.manage',
    ],
  },
  {
    id: 'sales_representative',
    name: 'Sales Representative',
    description: 'Customer accounts, institutional orders, contracts, and CRM follow-ups.',
    defaultFocus: 'Institutional Orders, Contracts & Client Follow-ups',
    lastModified: '2026-11-27',
    permissions: [
      'dashboard.view','orders.view','orders.create','orders.edit','orders.export','fulfillment.view',
      'customers.view','customers.create','customers.edit','products.view','inventory.view',
      'deliveries.view','crm.view','crm.manage','documents.view',
    ],
  },
  {
    id: 'procurement_officer',
    name: 'Procurement Officer',
    description: 'Supplier relationships, sourcing, purchase requests, purchasing, and supplier pricing.',
    defaultFocus: 'Purchase Requests, Supplier Prices & Replenishment',
    lastModified: '2026-11-27',
    permissions: [
      'dashboard.view','products.view','products.create','products.edit','inventory.view',
      'inventory.receive','procurement.view','procurement.create','suppliers.view',
      'suppliers.create','suppliers.edit','suppliers.approve','suppliers.suspend',
      'reports.view','documents.view','documents.manage',
    ],
  },
  {
    id: 'storekeeper',
    name: 'Storekeeper',
    description: 'Goods receiving, stock batches, inventory controls, picking, and fulfillment.',
    defaultFocus: 'Warehouse Stock, FEFO Expiry, Receiving & Picking',
    lastModified: '2026-11-27',
    permissions: [
      'dashboard.view','orders.view','fulfillment.view','fulfillment.manage','products.view',
      'inventory.view','inventory.receive','inventory.adjust','inventory.transfer',
      'procurement.view','deliveries.view','documents.view','documents.manage',
    ],
  },
  {
    id: 'logistics_officer',
    name: 'Logistics Officer',
    description: 'Fleet, drivers, dispatch assignments, delivery execution, and proof of delivery.',
    defaultFocus: 'Assigned Delivery Runs, Fleet & POD Capture',
    lastModified: '2026-11-27',
    permissions: [
      'dashboard.view','orders.view','fulfillment.view','deliveries.view','deliveries.dispatch',
      'fleet.view','documents.view','documents.manage',
    ],
  },
  {
    id: 'finance_officer',
    name: 'Finance Officer',
    description: 'Receivables, payables, payment recording, allocations, reconciliation, and financial reporting.',
    defaultFocus: 'Receivables Aging, Payables, Cash Flow & Reconciliation',
    lastModified: '2026-11-27',
    permissions: [
      'dashboard.view','orders.view','orders.approve','customers.view','customers.edit',
      'suppliers.view','products.view','inventory.view','procurement.view','procurement.approve',
      'finance.view','finance.issue_invoice','finance.record_payment','finance.allocate_payment','finance.reconcile',
      'reports.view','reports.export','approvals.view','approvals.approve','documents.view',
      'documents.manage','audit.view',
    ],
  },
  {
    id: 'viewer',
    name: 'Viewer',
    description: 'Read-only access to core business information. No create, edit, approve, export, or administration privileges.',
    defaultFocus: 'Business Overview & Read-only Monitoring',
    lastModified: '2026-11-27',
    permissions: [
      'dashboard.view','orders.view','fulfillment.view','customers.view','products.view',
      'inventory.view','procurement.view','suppliers.view','deliveries.view','fleet.view',
      'finance.view','crm.view','reports.view','approvals.view','documents.view',
    ],
  },
  {
    id: 'administrator',
    name: 'Administrator',
    description: 'System governance, employee onboarding, role and permission administration, and security oversight.',
    defaultFocus: 'Identity Governance, Role Matrix & System Audit',
    lastModified: '2026-11-27',
    permissions: ALL_PERMISSIONS.map((p) => p.key),
  },
];

const LEGACY_ROLE_ID_MAP: Record<string, InternalRoleId> = {
  executive: 'business_owner',
  operations_manager: 'manager',
  sales_rep: 'sales_representative',
  accounts_clerk: 'finance_officer',
  finance_manager: 'finance_officer',
  delivery_driver: 'logistics_officer',
};

export function getRolePermissions(
  roleId: string,
  roles: RoleDefinition[] = DEFAULT_ROLES
): PermissionKey[] {
  const canonicalRoleId = LEGACY_ROLE_ID_MAP[roleId] ?? roleId;
  const role = roles.find((r) => r.id === canonicalRoleId);
  return role ? role.permissions : ['dashboard.view'];
}

export function hasPermission(
  user: InternalUser | null | undefined,
  permission: PermissionKey,
  roles: RoleDefinition[] = DEFAULT_ROLES
): boolean {
  if (!user || user.status !== 'Active') return false;
  if (user.permissions) return user.permissions.includes(permission);
  const perms = getRolePermissions(user.roleId, roles);
  return perms.includes(permission);
}

export function hasAnyPermission(
  user: InternalUser | null | undefined,
  permissions: PermissionKey[],
  roles: RoleDefinition[] = DEFAULT_ROLES
): boolean {
  return permissions.some((p) => hasPermission(user, p, roles));
}

export const ROUTE_REQUIRED_PERMISSION: Record<string, PermissionKey> = {
  '/dashboard': 'dashboard.view',
  '/orders': 'orders.view',
  '/fulfillment': 'fulfillment.view',
  '/deliveries': 'deliveries.view',
  '/fleet': 'fleet.view',
  '/customers': 'customers.view',
  '/institutions': 'customers.view',
  '/crm': 'crm.view',
  '/products': 'products.view',
  '/inventory': 'inventory.view',
  '/procurement': 'procurement.view',
  '/suppliers': 'suppliers.view',
  '/invoices': 'finance.view',
  '/payments': 'finance.view',
  '/finance': 'finance.view',
  '/reports': 'reports.view',
  '/approvals': 'approvals.view',
  '/documents': 'documents.view',
  '/administration/users': 'administration.users.view',
  '/administration/roles': 'administration.roles.view',
  '/administration/audit-logs': 'audit.view',
  '/audit-logs': 'audit.view',
  '/settings': 'dashboard.view',
  '/profile': 'dashboard.view',
};
