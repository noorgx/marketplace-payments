'use client';
import { useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { replay } from './actions';

export function ReplayButton({ msgId }: { msgId: number }) {
  const [pending, start] = useTransition();
  return <Button size="sm" variant="outline" disabled={pending} onClick={() => start(async () => { const r = await replay(msgId); if (r.error) toast.error(r.error); else toast.success('Back on the queue.'); })}>Replay</Button>;
}
