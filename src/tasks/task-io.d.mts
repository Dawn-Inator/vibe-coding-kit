export function effectivePermissionUid(geteuid?: () => number, getuid?: () => number): number | undefined;
export function privateModeNeedsChmod(info: { mode: number; uid?: number }, mode: number, uid?: number): boolean;
export function ensurePrivateDirectory(path: string): Promise<void>;
export function atomicWriteFile(path: string, contents: string, faults?: { beforeRename?: () => void | Promise<void> }): Promise<void>;
export function atomicWriteFileSync(path: string, contents: string, options?: { mode?: number; beforeRename?: () => void }): void;
export function atomicCreateFile(path: string, contents: string): Promise<boolean>;
export function atomicCreateFileSync(path: string, contents: string, options?: { mode?: number }): boolean;
export function appendDurableLine(path: string, line: string): Promise<void>;
