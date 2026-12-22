import assert from 'node:assert/strict';
import { usesLegacyBusinessData } from '../legacy-data-routes';

for (const route of ['/dashboard', '/crm', '/customers', '/procurement', '/fleet', '/reports', '/approvals', '/documents', '/administration/roles']) {
  assert.equal(usesLegacyBusinessData(route), true, `${route} should display the legacy-data warning`);
}
for (const route of ['/orders', '/fulfillment', '/deliveries', '/inventory', '/finance', '/invoices', '/payments', '/login']) {
  assert.equal(usesLegacyBusinessData(route), false, `${route} should not be incorrectly labelled legacy`);
}
assert.equal(usesLegacyBusinessData('/dashboard/'), true);
assert.equal(usesLegacyBusinessData('/dashboard-preview'), false);
console.log('Phase 3F legacy-route classification: 19 assertions passed.');
