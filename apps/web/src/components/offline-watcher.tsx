import { useEffect } from 'react';
import { WifiOff } from 'lucide-react';
import { authClient } from '@/lib/auth-client';
import { rememberUser } from '@/lib/offline-cleanup';
import { useOnline } from '@/lib/use-online';

/** Tells the offline storage who is signed in (and clears it when it is someone new). */
export function OfflineOwner() {
  const { data } = authClient.useSession();
  const userId = data?.user.id;
  useEffect(() => {
    if (userId) void rememberUser(userId);
  }, [userId]);
  return null;
}

/** A small mark in the header while the browser has no network. */
export function OfflineIndicator({ className }: { className?: string }) {
  const online = useOnline();
  if (online) return null;
  return (
    <span
      role="status"
      title="You are offline. Your writing is saved on this device and sent when you are back."
      className={
        className ??
        'inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
      }
    >
      <WifiOff className="size-3" aria-hidden />
      Offline
    </span>
  );
}
