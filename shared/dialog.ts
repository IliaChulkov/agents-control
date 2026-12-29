import type { TerminalDialog } from './types.js';

export function isFolderTrust(dialog: TerminalDialog | null): boolean {
  return !!dialog && !dialog.numbered && dialog.options.length === 2 &&
    dialog.options.includes('No, exit') && dialog.options.includes('Yes, I trust this folder');
}
