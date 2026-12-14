import { Controller, Get } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Public } from '../auth/decorators/public.decorator';
import { User } from '../user/entities/user.entity';
import { GeneralSettingsService } from './services/general-settings.service';

/**
 * Frontend page settings controller
 * Returns only the minimal settings needed for frontend rendering; publicly readable
 */
@Controller('settings/frontend')
export class FrontendSettingsController {
  constructor(
    private readonly generalSettingsService: GeneralSettingsService,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
  ) {}

  @Public()
  @Get()
  async getSettings() {
    const [settings, owners] = await Promise.all([
      this.generalSettingsService.getFrontendSettings(),
      this.userRepository.count({ where: { isAdmin: true } }),
    ]);

    return {
      ...settings,
      setupRequired: owners === 0,
    };
  }
}
