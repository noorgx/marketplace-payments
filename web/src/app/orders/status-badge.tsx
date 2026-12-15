import { Badge } from '@/components/ui/badge';
import { label } from '@/lib/format';

const tone: Record<string, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  paid: 'default', shipped: 'secondary', delivered: 'secondary', paid_out: 'outline', refunded: 'outline', partially_refunded: 'secondary',
  disputed: 'destructive', expired: 'outline', pending_payment: 'outline', pending: 'outline', active: 'default', restricted: 'destructive',
};
export const StatusBadge = ({ status }: { status: string }) => <Badge variant={tone[status] ?? 'outline'}>{label(status)}</Badge>;
