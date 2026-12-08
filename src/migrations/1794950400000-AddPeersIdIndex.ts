import { MigrationInterface, QueryRunner } from 'typeorm';
import { isMySqlFamily } from '../database/mysql-dialect';

export const PEERS_ID_INDEX = 'IDX_peers_id';

/**
 * Add a non-unique index on `peers.id`.
 *
 * Web-client queries exclude ambiguous duplicate device IDs via
 * `NOT EXISTS (SELECT 1 FROM peers duplicate WHERE duplicate.id = peer.id AND duplicate.uuid <> peer.uuid)`.
 * Without an index on `peers.id`, every candidate row triggers a full table
 * scan. The index is intentionally non-unique because duplicate IDs are
 * permitted at the schema level and disambiguated by business logic.
 */
export class AddPeersIdIndex1794950400000 implements MigrationInterface {
  name = 'AddPeersIdIndex1794950400000';

  async up(queryRunner: QueryRunner): Promise<void> {
    const table = await queryRunner.getTable('peers');
    if (!table) {
      return;
    }

    if (
      table.indices.some(
        (index) => index.name?.toLowerCase() === PEERS_ID_INDEX.toLowerCase(),
      )
    ) {
      return;
    }

    const type = queryRunner.connection.options.type;

    if (type === 'sqlite') {
      await queryRunner.query(
        `CREATE INDEX IF NOT EXISTS "${PEERS_ID_INDEX}" ON "peers" ("id")`,
      );
      return;
    }

    if (isMySqlFamily(type)) {
      await queryRunner.query(
        `CREATE INDEX \`${PEERS_ID_INDEX}\` ON \`peers\` (\`id\`)`,
      );
      return;
    }

    throw new Error(`Unsupported database type: ${type}`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const table = await queryRunner.getTable('peers');
    if (!table) {
      return;
    }

    const existing = table.indices.find(
      (index) => index.name?.toLowerCase() === PEERS_ID_INDEX.toLowerCase(),
    );
    if (!existing) {
      return;
    }

    const type = queryRunner.connection.options.type;

    if (type === 'sqlite') {
      await queryRunner.query(`DROP INDEX IF EXISTS "${existing.name}"`);
      return;
    }

    if (isMySqlFamily(type)) {
      await queryRunner.query(`DROP INDEX \`${existing.name}\` ON \`peers\``);
      return;
    }

    throw new Error(`Unsupported database type: ${type}`);
  }
}
