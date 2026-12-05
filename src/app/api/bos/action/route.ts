import { NextRequest, NextResponse } from 'next/server';
import {
  hasActionPermissions,
  isActionDetails,
  resolveActionPermission,
  type ActionDetails,
} from '@/lib/auth/action-permissions';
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
      operation?: string;
      details?: ActionDetails;
    } | null;

    if (
      !body ||
      typeof body.operation !== 'string' ||
      (body.details !== undefined && !isActionDetails(body.details))
    ) {
      return NextResponse.json(
        { error: 'Invalid server action request payload.' },
        { status: 400 },
      );
    }

    const requirement = resolveActionPermission(body.operation, body.details);
    if (!requirement) {
      return NextResponse.json(
        { error: 'Unknown or invalid operation.' },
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

    if (!hasActionPermissions(requirement, roleAccess.permissions)) {
      return NextResponse.json(
        {
          error: `RBAC Authorization Denied: The operator lacks permission for '${body.operation}'.`,
        },
        { status: 403 },
      );
    }

    return NextResponse.json({
      ok: true,
      authorized: true,
      persisted: false,
      verifiedAt: new Date().toISOString(),
      actor: {
        id: operator.profile.id,
        fullName: operator.profile.fullName,
        roleName: roleAccess.role.name,
        email: operator.profile.email,
      },
      operation: body.operation,
      message: "Permission preflight completed. The business operation was not persisted by this endpoint.",
    });
  } catch {
    return NextResponse.json(
      { error: 'Unable to verify this server action request.' },
      { status: 503 },
    );
  }
}
