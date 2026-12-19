import { MigrationInterface, QueryRunner } from 'typeorm';
import { isMySqlFamily } from '../database/mysql-dialect';

export class AddCustomClientConfigName1795036800000
  implements MigrationInterface
{
  name = 'AddCustomClientConfigName1795036800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('custom_client_builds'))) {
      return;
    }

    const type = queryRunner.connection.options.type;

    if (type === 'sqlite') {
      if (!(await queryRunner.hasColumn('custom_client_builds', 'configName')))
        await queryRunner.query(
          'ALTER TABLE "custom_client_builds" ADD "configName" text',
        );
      return;
    }

    if (isMySqlFamily(type)) {
      if (!(await queryRunner.hasColumn('custom_client_builds', 'configName')))
        await queryRunner.query(
          'ALTER TABLE `custom_client_builds` ADD `configName` text NULL',
        );
      return;
    }

    throw new Error(`Unsupported database type: ${type}`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('custom_client_builds'))) {
      return;
    }
    if (await queryRunner.hasColumn('custom_client_builds', 'configName'))
      await queryRunner.dropColumn('custom_client_builds', 'configName');
  }
}
