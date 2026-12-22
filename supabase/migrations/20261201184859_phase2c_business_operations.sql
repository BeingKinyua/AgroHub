-- Invoice issuance is a distinct business action from recording a payment.
insert into public.permissions (key, module, action, description)
values (
  'finance.issue_invoice',
  'Finance',
  'Create',
  'Issue invoices for verified deliveries'
)
on conflict (key) do update set
  module = excluded.module,
  action = excluded.action,
  description = excluded.description;

-- Finance Officers own invoice issuance. Administrators continue to receive
-- the complete permission catalogue through the existing administrator grant.
insert into public.role_permissions (role_id, permission_key)
values ('finance_officer', 'finance.issue_invoice')
on conflict do nothing;
