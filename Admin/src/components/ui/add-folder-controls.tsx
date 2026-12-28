import * as Dialog from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';
import { Button } from './button';

export function AddFolderControls({ open, onOpenChange, children }: { open: boolean; onOpenChange: (open: boolean) => void; children: ReactNode }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Trigger asChild>
        <Button variant="outline">Add folder</Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog-content folder-dialog">
          <Dialog.Title>Add folder</Dialog.Title>
          <Dialog.Description>
            Choose a folder including its subfolders. Review every group before anything is uploaded. OBJ companions follow mtllib and texture references;
            FBX and BLEND textures are suggestions you confirm. Each group holds one asset file and at most 63 companions within 150 MiB.
          </Dialog.Description>
          {children}
          <Dialog.Close asChild>
            <Button variant="outline">Close</Button>
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
