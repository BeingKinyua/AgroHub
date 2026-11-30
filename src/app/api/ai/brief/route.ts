import { NextRequest, NextResponse } from 'next/server';
import { getCurrentOperator, getOperatorRoleAccess } from '@/lib/auth/server-identity';
import { generateRoleAwareOperationalBrief } from '@/lib/ai/operational-intelligence';

export async function POST(req: NextRequest) {
  try {
    const operator = await getCurrentOperator();
    if (operator.ok === false) {
      return NextResponse.json(
        { error: operator.error },
        { status: operator.status },
      );
    }

    const roleAccess = await getOperatorRoleAccess(operator.profile);
    if (roleAccess.error || !roleAccess.role) {
      return NextResponse.json(
        { error: roleAccess.error ?? 'Unable to verify the operator role.' },
        { status: 503 },
      );
    }

    const body = (await req.json()) as {
      openOrdersCount?: number;
      expiringBatchesCount?: number;
      pendingApprovalsCount?: number;
      overdueReceivablesKes?: number;
      upcomingPayablesKes?: number;
    };
    const user = { ...operator.profile, roleName: roleAccess.role.name };

    const brief = await generateRoleAwareOperationalBrief({
      user,
      grantedPermissions: roleAccess.permissions,
      openOrdersCount: body.openOrdersCount ?? 0,
      expiringBatchesCount: body.expiringBatchesCount ?? 0,
      pendingApprovalsCount: body.pendingApprovalsCount ?? 0,
      overdueReceivablesKes: body.overdueReceivablesKes ?? 0,
      upcomingPayablesKes: body.upcomingPayablesKes ?? 0,
    });

    return NextResponse.json(brief);
  } catch {
    return NextResponse.json(
      { error: 'Unable to generate operational brief.' },
      { status: 500 },
    );
  }
}
