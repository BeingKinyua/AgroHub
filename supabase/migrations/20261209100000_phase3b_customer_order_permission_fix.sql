-- Phase 3B.3 corrective migration:
-- Align customer-order creation with the canonical RBAC key: orders.create.
-- The original Phase 3B.3 migration mistakenly checked order.create (singular).

BEGIN;

DO $migration$
DECLARE
    v_definition text;
BEGIN
    v_definition := pg_get_functiondef(
        'private.create_customer_order(jsonb)'::regprocedure
    );

    IF position(
        'private.has_permission(''order.create'')'
        IN v_definition
    ) = 0 THEN
        RAISE EXCEPTION
            'Expected singular order.create permission check was not found; refusing to alter an unexpected function definition.';
    END IF;

    IF position(
        'private.has_permission(''orders.create'')'
        IN v_definition
    ) > 0 THEN
        RAISE EXCEPTION
            'The canonical orders.create permission check is already present; inspect the function before applying this migration.';
    END IF;

    IF position(
        'Missing order.create permission.'
        IN v_definition
    ) = 0 THEN
        RAISE EXCEPTION
            'Expected singular permission error message was not found; refusing to alter an unexpected function definition.';
    END IF;

    v_definition := replace(
        v_definition,
        'private.has_permission(''order.create'')',
        'private.has_permission(''orders.create'')'
    );

    v_definition := replace(
        v_definition,
        'Missing order.create permission.',
        'Missing orders.create permission.'
    );

    EXECUTE v_definition;

    v_definition := pg_get_functiondef(
        'private.create_customer_order(jsonb)'::regprocedure
    );

    IF position(
        'private.has_permission(''orders.create'')'
        IN v_definition
    ) = 0
       OR position(
        'private.has_permission(''order.create'')'
        IN v_definition
    ) > 0
       OR position(
        'Missing orders.create permission.'
        IN v_definition
    ) = 0 THEN
        RAISE EXCEPTION
            'Customer-order permission correction failed its post-deployment verification.';
    END IF;
END;
$migration$;

COMMIT;
