import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { User } from '../modules/user/entities/user.entity';
import { DatabaseInitService } from './database-init.service';

jest.mock('uuid', () => {
  const cryptoModule =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return { v4: cryptoModule.randomUUID };
});

describe('DatabaseInitService first-run setup', () => {
  const originalPassword = process.env.ADMIN_PASSWORD;
  let log: jest.SpyInstance;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    delete process.env.ADMIN_PASSWORD;
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = originalPassword;
    jest.restoreAllMocks();
  });

  function createService(owners: number) {
    const userRepository = {
      count: jest.fn().mockResolvedValue(owners),
      findOne: jest.fn(),
      create: jest.fn((user: Partial<User>) => user),
      save: jest.fn().mockResolvedValue(undefined),
    };
    const query = {
      delete: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 0 }),
    };
    const dataSource = {
      options: { type: 'sqlite' },
      query: jest.fn().mockResolvedValue(undefined),
    };
    const service = new DatabaseInitService(
      userRepository as never,
      { findOne: jest.fn().mockResolvedValue(null) } as never,
      { createQueryBuilder: jest.fn().mockReturnValue(query) } as never,
      {
        initializeStorage: jest.fn().mockResolvedValue({ guid: 'default' }),
      } as never,
      dataSource as never,
    );
    const internals = service as unknown as {
      cleanupUnusedDefaultOidcProviders: jest.Mock;
      cleanupExpiredAuthStates: jest.Mock;
    };
    const cleanupUnusedDefaultOidcProviders =
      (internals.cleanupUnusedDefaultOidcProviders = jest.fn());
    const cleanupExpiredAuthStates = (internals.cleanupExpiredAuthStates =
      jest.fn());
    return {
      service,
      userRepository,
      dataSource,
      cleanupUnusedDefaultOidcProviders,
      cleanupExpiredAuthStates,
    };
  }

  it('never creates an owner implicitly, even when ADMIN_PASSWORD is set', async () => {
    const password = ' legacy-bootstrap-secret-sentinel ';
    process.env.ADMIN_PASSWORD = password;
    const { service, userRepository } = createService(0);

    await service.onModuleInit();

    expect(userRepository.create).not.toHaveBeenCalled();
    expect(userRepository.save).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      'No administrator account exists. Complete first-run setup at /setup in the web UI.',
    );
    const logs = JSON.stringify([log.mock.calls, warn.mock.calls]);
    expect(logs).not.toContain(password.trim());
  });

  it('treats an empty ADMIN_PASSWORD as unset without crashing startup', async () => {
    process.env.ADMIN_PASSWORD = '';
    const { service, userRepository } = createService(0);

    await service.onModuleInit();

    expect(userRepository.create).not.toHaveBeenCalled();
    expect(userRepository.save).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      'No administrator account exists. Complete first-run setup at /setup in the web UI.',
    );
  });

  it('leaves an existing owner untouched and does not warn', async () => {
    process.env.ADMIN_PASSWORD = 'replacement-secret-sentinel';
    const { service, userRepository } = createService(1);

    await service.onModuleInit();

    expect(userRepository.create).not.toHaveBeenCalled();
    expect(userRepository.save).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    const logs = JSON.stringify([log.mock.calls, warn.mock.calls]);
    expect(logs).not.toContain('replacement-secret-sentinel');
  });
});

describe('DatabaseInitService owner startup guard', () => {
  function createService() {
    const userRepository = {
      count: jest.fn(),
    };
    const dataSource = {
      query: jest.fn().mockResolvedValue(undefined),
      options: { type: 'sqlite' as const },
    };
    const service = new DatabaseInitService(
      userRepository as never,
      undefined as never,
      undefined as never,
      {
        initializeStorage: jest.fn().mockResolvedValue({ guid: 'default' }),
      } as never,
      dataSource as never,
    );
    const internals = service as unknown as {
      cleanupUnusedDefaultOidcProviders: jest.Mock;
      cleanupExpiredAuthStates: jest.Mock;
    };
    const cleanupUnusedDefaultOidcProviders =
      (internals.cleanupUnusedDefaultOidcProviders = jest.fn());
    const cleanupExpiredAuthStates = (internals.cleanupExpiredAuthStates =
      jest.fn());
    return {
      service,
      userRepository,
      dataSource,
      cleanupUnusedDefaultOidcProviders,
      cleanupExpiredAuthStates,
    };
  }

  it.each([0, 1])('continues startup with %i owner(s)', async (owners) => {
    const context = createService();
    context.userRepository.count.mockResolvedValue(owners);

    await context.service.onModuleInit();

    expect(context.dataSource.query).toHaveBeenCalledWith(
      'CREATE UNIQUE INDEX IF NOT EXISTS UQ_users_single_owner ON users (isAdmin) WHERE isAdmin = 1',
    );
    expect(context.cleanupUnusedDefaultOidcProviders).toHaveBeenCalledTimes(1);
    expect(context.cleanupExpiredAuthStates).toHaveBeenCalledTimes(1);
  });

  it('rejects startup when legacy data contains multiple owners', async () => {
    const context = createService();
    context.userRepository.count.mockResolvedValue(2);

    await expect(context.service.onModuleInit()).rejects.toThrow(
      'Database contains 2 system owners',
    );
    expect(context.dataSource.query).not.toHaveBeenCalled();
    expect(context.cleanupUnusedDefaultOidcProviders).not.toHaveBeenCalled();
    expect(context.cleanupExpiredAuthStates).not.toHaveBeenCalled();
  });

  it('reports duplicate owners when creating the SQLite owner index fails', async () => {
    const context = createService();
    context.userRepository.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(2);
    context.dataSource.query.mockRejectedValue(
      new QueryFailedError(
        'CREATE UNIQUE INDEX',
        [],
        new Error('UNIQUE constraint failed'),
      ),
    );

    await expect(context.service.onModuleInit()).rejects.toThrow(
      'Database contains 2 system owners',
    );
    expect(context.cleanupUnusedDefaultOidcProviders).not.toHaveBeenCalled();
    expect(context.cleanupExpiredAuthStates).not.toHaveBeenCalled();
  });

  it('rethrows unexpected SQLite index errors', async () => {
    const context = createService();
    context.userRepository.count.mockResolvedValue(1);
    const failure = new QueryFailedError(
      'CREATE UNIQUE INDEX',
      [],
      new Error('disk I/O error'),
    );
    context.dataSource.query.mockRejectedValue(failure);

    await expect(context.service.onModuleInit()).rejects.toBe(failure);
  });

  it('does not create the partial index on MySQL', async () => {
    const userRepository = {
      count: jest.fn().mockResolvedValue(0),
    };
    const dataSource = {
      query: jest.fn(),
      options: { type: 'mysql' as const },
    };
    const service = new DatabaseInitService(
      userRepository as never,
      undefined as never,
      undefined as never,
      {
        initializeStorage: jest.fn().mockResolvedValue({ guid: 'default' }),
      } as never,
      dataSource as never,
    );
    const internals = service as unknown as {
      cleanupUnusedDefaultOidcProviders: jest.Mock;
      cleanupExpiredAuthStates: jest.Mock;
    };
    internals.cleanupUnusedDefaultOidcProviders = jest.fn();
    internals.cleanupExpiredAuthStates = jest.fn();

    await service.onModuleInit();

    expect(dataSource.query).not.toHaveBeenCalled();
    expect(internals.cleanupUnusedDefaultOidcProviders).toHaveBeenCalledTimes(
      1,
    );
    expect(internals.cleanupExpiredAuthStates).toHaveBeenCalledTimes(1);
  });
});
