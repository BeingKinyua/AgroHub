import { NextRequest, NextResponse } from 'next/server';
import { hasDatabasePermission } from '@/lib/auth/identity-access';
import { getCurrentOperator, getOperatorRoleAccess } from '@/lib/auth/server-identity';

export async function POST(req: NextRequest) {
  try {
    const operator = await getCurrentOperator();
    if (operator.ok === false) {
      return NextResponse.json(
        { error: operator.error },
        { status: operator.status },
      );
    }

    const body = (await req.json()) as {
      requiredPermission?: string;
      actionName?: string;
      payload?: Record<string, unknown>;
    };

    if (
      !body ||
      typeof body.actionName !== 'string' ||
      (body.requiredPermission !== undefined &&
        typeof body.requiredPermission !== 'string')
    ) {
      return NextResponse.json(
        { error: 'Invalid server action request payload.' },
        { status: 400 },
      );
    }

    const roleAccess = await getOperatorRoleAccess(operator.profile);
    if (roleAccess.error || !roleAccess.role) {
      return NextResponse.json(
        { error: roleAccess.error ?? 'Unable to verify the operator role.' },
        { status: 503 },
      );
    }

    if (
      body.requiredPermission &&
      !hasDatabasePermission(body.requiredPermission, roleAccess.permissions)
    ) {
      return NextResponse.json(
        {
          error: `RBAC Authorization Denied: Missing required permission '${body.requiredPermission}' for action '${body.actionName}'.`,
        },
        { status: 403 },
      );
    }

    return NextResponse.json({
      ok: true,
      verifiedAt: new Date().toISOString(),
      actor: {
        id: operator.profile.id,
        fullName: operator.profile.fullName,
        roleName: roleAccess.role.name,
        email: operator.profile.email,
      },
      actionName: body.actionName,
      payload: body.payload,
    });
  } catch {
    return NextResponse.json(
      { error: 'Unable to verify this server action request.' },
      { status: 503 },
    );
  }
}
