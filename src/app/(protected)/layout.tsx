import { AppShell } from '@/components/layout/AppShell';
import { getCurrentOperator } from '@/lib/auth/server-identity';
import { redirect } from 'next/navigation';

export default async function ProtectedLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const operator = await getCurrentOperator();
  if (!operator.ok) redirect('/login');

  return <AppShell initialUser={operator.profile}>{children}</AppShell>;
}
