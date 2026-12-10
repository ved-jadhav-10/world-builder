import { Toaster } from 'sonner';
import { useResolvedTheme } from '@/lib/theme';
import { useToastsRaised } from '@/lib/toast-offset';

/** Room for the companion's tab bar (64 px) and the home-indicator strip on a phone. */
const ABOVE_TAB_BAR = 'calc(5.5rem + env(safe-area-inset-bottom))';

/** The app's toasts: in the theme on screen, and above the companion's tab bar when it is open. */
export function AppToaster() {
  const theme = useResolvedTheme();
  const raised = useToastsRaised();
  const offset = raised ? { bottom: ABOVE_TAB_BAR } : undefined;
  return (
    <Toaster
      position="bottom-right"
      theme={theme}
      richColors
      closeButton
      offset={offset}
      mobileOffset={offset}
    />
  );
}
