import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import { SystemSetting } from '../settings/entities/system-setting.entity';
import { User, UserStatus } from '../user/entities/user.entity';
import { UserGroupService } from '../user-group/user-group.service';
import { RbacAuditService } from '../rbac/services/rbac-audit.service';
import { SetupDto } from './dto/setup.dto';

const SETUP_COMPLETED_KEY = 'setup.completedAt';

export interface SetupResult {
  message: string;
}

/**
 * Creates the first system owner when the database has no administrator.
 *
 * The frontend reaches this service through a public, rate-limited endpoint.
 * Once an owner exists the endpoint reports a conflict, so the first visitor
 * can initialize the installation but nobody can register themselves later.
 */
@Injectable()
export class SetupService {
  private readonly logger = new Logger(SetupService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly dataSource: DataSource,
    private readonly userGroupService: UserGroupService,
    private readonly auditService: RbacAuditService,
  ) {}

  async createInitialAdmin(dto: SetupDto): Promise<SetupResult> {
    const username = dto.username.trim();
    if (!username) {
      throw new BadRequestException('Username must not be empty');
    }
    if (username.length < 3) {
      throw new BadRequestException('Username must be at least 3 characters');
    }
    if (username.length > 64) {
      throw new BadRequestException('Username must be 64 characters or fewer');
    }

    const email = dto.email?.trim() || null;
    const displayName = dto.display_name?.trim() || null;
    const password = await bcrypt.hash(dto.password, 10);
    const defaultGroup = await this.userGroupService.ensureDefaultGroup();

    let admin: User;
    try {
      admin = await this.dataSource.transaction(async (manager) => {
        const userRepository = manager.getRepository(User);
        const settingRepository = manager.getRepository(SystemSetting);

        const existingOwner = await userRepository.findOne({
          where: { isAdmin: true },
          select: ['guid'],
        });
        if (existingOwner) {
          throw new ConflictException('System already initialized');
        }

        await this.claimSetup(settingRepository);

        const existingUsername = await userRepository.findOne({
          where: { username },
          select: ['guid'],
        });
        if (existingUsername) {
          throw new ConflictException('Username already exists');
        }

        if (email) {
          const existingEmail = await userRepository.findOne({
            where: { email },
            select: ['guid'],
          });
          if (existingEmail) {
            throw new ConflictException('Email already exists');
          }
        }

        const user = userRepository.create({
          guid: uuidv4(),
          username,
          displayName,
          email,
          password,
          status: UserStatus.ACTIVE,
          isAdmin: true,
          note: 'Initial administrator account',
          userGroupGuid: defaultGroup.guid,
        });
        return userRepository.save(user);
      });
    } catch (error) {
      if (this.isUniqueConstraintError(error)) {
        const owner = await this.userRepository.findOne({
          where: { isAdmin: true },
          select: ['guid'],
        });
        if (owner) {
          throw new ConflictException('System already initialized');
        }
        // The setup marker is claimed inside the transaction and mapped to
        // "System already initialized" above, so a remaining unique violation
        // is a concurrent registration of the same username or email.
        throw new ConflictException('Username or email already exists');
      }
      throw error;
    }

    try {
      await this.auditService.record({
        actorUserGuid: admin.guid,
        targetType: 'user',
        targetGuid: admin.guid,
        action: 'setup.owner.create',
        result: 'allowed',
        afterState: { username },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Unable to persist setup audit: ${message}`);
    }

    this.logger.log(`Initial administrator created: ${admin.guid}`);
    return { message: 'Initial administrator created successfully' };
  }

  /**
   * Claims first-run setup by inserting a marker row inside the setup
   * transaction. The primary key makes the claim atomic across replicas, so at
   * most one installation attempt can create the owner. This is required even
   * though no administrator is created at startup: SQLite has a partial unique
   * index for owners, but MySQL/MariaDB does not support one, so without the
   * marker concurrent `POST /api/setup` requests could each pass the owner
   * check and create separate owners. A pre-existing marker means setup already
   * completed (or was completed on a database whose owner rows were later
   * removed manually); recover such a database by deleting the
   * `setup.completedAt` row and the stale owner state before retrying.
   */
  private async claimSetup(
    settingRepository: Repository<SystemSetting>,
  ): Promise<void> {
    const marker = settingRepository.create({
      key: SETUP_COMPLETED_KEY,
      value: new Date().toISOString(),
      category: 'setup',
      description: 'First-run setup completion marker',
      isSensitive: false,
    });

    try {
      await settingRepository.insert(marker);
    } catch (error) {
      if (this.isUniqueConstraintError(error)) {
        throw new ConflictException('System already initialized');
      }
      throw error;
    }
  }

  private isUniqueConstraintError(error: unknown): boolean {
    if (!(error instanceof QueryFailedError)) return false;
    const message = error.message.toUpperCase();
    return (
      message.includes('UNIQUE') ||
      message.includes('DUPLICATE') ||
      message.includes('ER_DUP_ENTRY')
    );
  }
}
