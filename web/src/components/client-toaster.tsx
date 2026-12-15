'use client';
import { useEffect, useState } from 'react';
import { Toaster } from '@/components/ui/sonner';

/** Sonner reads the clock while rendering; mounting it after hydration keeps prerendering deterministic. */
export function ClientToaster() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted ? <Toaster /> : null;
}
