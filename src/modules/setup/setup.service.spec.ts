import 'reflect-metadata';
import { ConflictException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { QueryFailedError } from 'typeorm';
import { SetupService } from './setup.service';
import { User } from '../user/entities/user.entity';

jest.mock('uuid', () => ({
  v4: jest.requireActual<typeof import('node:crypto')>('node:crypto')
    .randomUUID,
}));

describe('SetupService', () => {
  const userRepository = {
    findOne: jest.fn(),
    create: jest.fn((user: Partial<User>) => user),
    save: jest.fn((user: Partial<User>) => Promise.resolve(user)),
  };
  const settingRepository = {
    create: jest.fn((setting: Record<string, unknown>) => setting),
    insert: jest.fn().mockResolvedValue(undefined),
    delete: jest.fn().mockResolvedValue(undefined),
  };
  const manager = {
    getRepository: jest.fn((entity: unknown) => {
      if (entity === User) return userRepository;
      return settingRepository;
    }),
  };
  const dataSource = {
    transaction: jest.fn(
      (callback: (entityManager: unknown) => Promise<User>) =>
        callback(manager),
    ),
  };
  const userGroupService = {
    ensureDefaultGroup: jest.fn().mockResolvedValue({ guid: 'default-group' }),
  };
  const auditService = {
    record: jest.fn().mockResolvedValue(undefined),
  };

  let service: SetupService;

  beforeEach(() => {
    jest.clearAllMocks();
    userRepository.findOne.mockResolvedValue(null);
    settingRepository.insert.mockResolvedValue(undefined);
    service = new SetupService(
      userRepository as never,
      dataSource as never,
      userGroupService as never,
      auditService as never,
    );
  });

  const dto = {
    username: '  admin  ',
    display_name: 'Administrator',
    email: 'admin@example.com',
    password: 'secret-password',
  };

  it('creates the first owner with a hashed password and records an audit event', async () => {
    const result = await service.createInitialAdmin(dto);

    expect(result).toEqual({
      message: 'Initial administrator created successfully',
    });
    const created = userRepository.create.mock.calls[0][0] as User;
    expect(created).toMatchObject({
      username: 'admin',
      displayName: 'Administrator',
      email: 'admin@example.com',
      isAdmin: true,
      userGroupGuid: 'default-group',
    });
    expect(await bcrypt.compare(dto.password, created.password)).toBe(true);
    expect(bcrypt.getRounds(created.password)).toBe(10);
    expect(settingRepository.insert).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'setup.completedAt' }),
    );
    expect(auditService.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'setup.owner.create',
        targetGuid: created.guid,
        result: 'allowed',
      }),
    );
  });

  it('rejects initialization when an owner already exists', async () => {
    userRepository.findOne.mockResolvedValueOnce({ guid: 'existing-owner' });

    await expect(service.createInitialAdmin(dto)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(userRepository.save).not.toHaveBeenCalled();
    expect(auditService.record).not.toHaveBeenCalled();
  });

  it('rejects a duplicate username', async () => {
    userRepository.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ guid: 'existing-user' });

    await expect(service.createInitialAdmin(dto)).rejects.toThrow(
      'Username already exists',
    );
    expect(userRepository.save).not.toHaveBeenCalled();
  });

  it('rejects a duplicate email', async () => {
    userRepository.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ guid: 'existing-user' });

    await expect(service.createInitialAdmin(dto)).rejects.toThrow(
      'Email already exists',
    );
    expect(userRepository.save).not.toHaveBeenCalled();
  });

  it('reports a conflict when a concurrent request claims the same username', async () => {
    userRepository.save.mockRejectedValueOnce(
      new QueryFailedError(
        'INSERT',
        [],
        new Error('UNIQUE constraint failed: users.username'),
      ),
    );

    await expect(service.createInitialAdmin(dto)).rejects.toThrow(
      'Username or email already exists',
    );
    expect(auditService.record).not.toHaveBeenCalled();
  });

  it('reports a conflict when another replica claimed setup first', async () => {
    settingRepository.insert.mockRejectedValueOnce(
      new QueryFailedError(
        'INSERT',
        [],
        new Error('UNIQUE constraint failed: system_settings.key'),
      ),
    );
    userRepository.findOne.mockResolvedValueOnce(null);

    await expect(service.createInitialAdmin(dto)).rejects.toThrow(
      'System already initialized',
    );
    expect(userRepository.save).not.toHaveBeenCalled();
  });
});
