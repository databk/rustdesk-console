import { SysinfoController } from './sysinfo.controller';
import type { SysinfoService } from './sysinfo.service';

jest.mock('uuid', () => {
  const cryptoModule =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return { v4: cryptoModule.randomUUID };
});

/**
 * The body token matters to native clients: `ID_NOT_FOUND` makes them retry
 * sysinfo on every heartbeat, while any other token spaces retries out. A
 * tombstoned device must not trigger the retry burst described in #590.
 */
describe('sysinfo controller responses', () => {
  const submit = async (result: {
    found: boolean;
    tombstoned?: boolean;
  }): Promise<string> => {
    const service = {
      createSysinfo: jest.fn().mockResolvedValue(result),
    };
    const controller = new SysinfoController(
      service as unknown as SysinfoService,
    );
    return controller.submitSysInfo({} as never);
  };

  it('acknowledges stored sysinfo', async () => {
    await expect(submit({ found: true })).resolves.toBe('SYSINFO_UPDATED');
  });

  it('tells a tombstoned client not to retry in bursts', async () => {
    await expect(submit({ found: false, tombstoned: true })).resolves.toBe(
      'ID_DELETED',
    );
  });

  it('still reports an unknown device', async () => {
    await expect(submit({ found: false })).resolves.toBe('ID_NOT_FOUND');
  });
});
