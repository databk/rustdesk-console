import { lstatSync, readFileSync } from 'node:fs';
import { atomicWrite, missing } from './io';
import { UpdateError } from './errors';
export interface MaintenanceState {
  schemaVersion: 1;
  jobId: string;
  active: boolean;
  allowStart: boolean;
}
export function maintenancePath(): string | undefined {
  return process.env.SYSTEM_UPDATE_MAINTENANCE_FILE;
}
export function readMaintenance(
  path = maintenancePath(),
): MaintenanceState | null {
  if (!path) return null;
  try {
    const stat = lstatSync(path);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      (process.platform !== 'win32' && (stat.mode & 0o022) !== 0) ||
      (process.platform === 'linux' &&
        typeof process.getuid === 'function' &&
        process.getuid() === 0 &&
        stat.uid !== 0)
    ) {
      throw new Error('unsafe maintenance file');
    }
    const state = JSON.parse(readFileSync(path, 'utf8')) as MaintenanceState;
    if (
      state.schemaVersion !== 1 ||
      typeof state.active !== 'boolean' ||
      typeof state.allowStart !== 'boolean'
    )
      throw new Error('invalid maintenance state');
    return state;
  } catch (error: unknown) {
    if (missing(error)) return null;
    throw new UpdateError(
      'MAINTENANCE_STATE_INVALID',
      'The persistent maintenance fence is unreadable.',
    );
  }
}
export function businessWritesAllowed(): boolean {
  try {
    return !readMaintenance()?.active;
  } catch {
    return false;
  }
}
/** Wait before importing ORM or migration code across a recovery snapshot boundary. */
export async function waitForApplicationStart(): Promise<void> {
  for (;;) {
    const state = readMaintenance();
    if (!state?.active || state.allowStart) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
export async function writeMaintenance(
  path: string,
  jobId: string,
  active: boolean,
  allowStart: boolean,
): Promise<void> {
  await atomicWrite(
    path,
    { schemaVersion: 1, jobId, active, allowStart } satisfies MaintenanceState,
    0o644,
    0o755,
  );
}
