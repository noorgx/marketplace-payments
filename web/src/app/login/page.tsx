import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoginForm } from './form';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return (
    <Card className="mx-auto max-w-sm">
      <CardHeader><CardTitle>Sign in</CardTitle><CardDescription>Buy from independent makers, or open your own shop.</CardDescription></CardHeader>
      <CardContent><LoginForm next={next?.startsWith('/') ? next : '/'} /></CardContent>
    </Card>
  );
}
