import { toast } from 'sonner';
import { richTextBlocks } from '@atlas/shared';
import type { KeptCopy } from '@/lib/offline-room';

/** The plain words of a kept copy, one paragraph after another. */
export const keptCopyText = (copy: KeptCopy): string => richTextBlocks(copy.text).join('\n\n');

export async function copyKeptText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Copied');
  } catch {
    toast.error('Could not copy. Select the text and copy it by hand.');
  }
}
