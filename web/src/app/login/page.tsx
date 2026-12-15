import { Suspense } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LoginForm } from './form';

export default function LoginPage() {
  return (
    <Card className="mx-auto max-w-sm">
      <CardHeader><CardTitle>Sign in</CardTitle><CardDescription>Buy from independent makers, or open your own shop.</CardDescription></CardHeader>
      <CardContent><Suspense><LoginForm /></Suspense></CardContent>
    </Card>
  );
}
