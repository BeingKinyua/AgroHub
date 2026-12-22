update public.permissions
set description = 'Remove products only when no price history or linked business records exist; archive otherwise.'
where key = 'products.delete';
