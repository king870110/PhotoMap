import { assignRelativePath, isSupportedImageName } from './photoParser';

function isHiddenName(name: string): boolean {
  return name.startsWith('.') || name.startsWith('._') || name === '@eaDir';
}

export function supportsDirectoryPicker(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.showDirectoryPicker === 'function'
  );
}

/** Opens the native folder picker. Returns null when the user cancels. */
export async function pickDirectory(): Promise<FileSystemDirectoryHandle | null> {
  try {
    return await window.showDirectoryPicker({
      id: 'photomap-photos',
      mode: 'read',
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return null;
    }
    throw error;
  }
}

export async function queryDirectoryPermission(
  handle: FileSystemDirectoryHandle
): Promise<PermissionState> {
  return handle.queryPermission({ mode: 'read' });
}

export async function requestDirectoryPermission(
  handle: FileSystemDirectoryHandle
): Promise<PermissionState> {
  return handle.requestPermission({ mode: 'read' });
}

/**
 * Walks a user-chosen directory and returns image files with folder-relative paths.
 * Non-image files are ignored so a mixed folder does not flood the skipped list.
 */
export async function collectFolderImageFiles(
  root: FileSystemDirectoryHandle,
  onVisit?: (name: string, count: number) => void
): Promise<File[]> {
  const files: File[] = [];

  const walk = async (
    dir: FileSystemDirectoryHandle,
    prefix: string
  ): Promise<void> => {
    for await (const [name, handle] of dir.entries()) {
      if (isHiddenName(name)) continue;
      if (handle.kind === 'directory') {
        const next = prefix ? `${prefix}/${name}` : name;
        await walk(handle as FileSystemDirectoryHandle, next);
        continue;
      }
      if (handle.kind !== 'file' || !isSupportedImageName(name)) continue;
      const file = await (handle as FileSystemFileHandle).getFile();
      const relativePath = prefix ? `${prefix}/${name}` : name;
      assignRelativePath(file, relativePath);
      files.push(file);
      onVisit?.(name, files.length);
    }
  };

  await walk(root, '');
  return files;
}
