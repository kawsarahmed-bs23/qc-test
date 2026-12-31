import { execFileSync } from 'child_process';
import * as path from 'path';
import { env, ROOT_DIR, type LocalSql } from '@config/env.config';

const SEED_DIR = path.join(ROOT_DIR, 'seed');

export function canSeedLocalDb(): boolean {
  return env.localSql !== null;
}

export function runSeedScript(fileName: string, variables: Record<string, string> = {}): string {
  if (!env.localSql) {
    throw new Error('LOCAL_SQL_SERVER / LOCAL_SQL_DATABASE are not set, or ENV is not local.');
  }

  return execFileSync('sqlcmd', ['-S', env.localSql.server, '-d', env.localSql.database, '-E', '-C', '-I', '-b', '-i', path.join(SEED_DIR, fileName)], {
    encoding: 'utf8',
    env: { ...process.env, ...variables },
  });
}

export function querySingleValue(query: string): string | null {
  if (!env.localSql) {
    throw new Error('LOCAL_SQL_SERVER / LOCAL_SQL_DATABASE are not set, or ENV is not local.');
  }

  return runQuery(env.localSql, query);
}

export function canUseIdentityDb(): boolean {
  return env.identitySql !== null;
}

export function runIdentitySeedScript(fileName: string, variables: Record<string, string> = {}): string {
  if (!env.identitySql) {
    throw new Error('LOCAL_SQL_SERVER / IDENTITY_SQL_DATABASE are not set, or ENV is not local.');
  }

  return execFileSync('sqlcmd', ['-S', env.identitySql.server, '-d', env.identitySql.database, '-E', '-C', '-I', '-b', '-i', path.join(SEED_DIR, fileName)], {
    encoding: 'utf8',
    env: { ...process.env, ...variables },
  });
}

export function queryIdentityDb(query: string): string | null {
  if (!env.identitySql) {
    throw new Error('LOCAL_SQL_SERVER / IDENTITY_SQL_DATABASE are not set, or ENV is not local.');
  }

  return runQuery(env.identitySql, query);
}

export function canUseMasterDb(): boolean {
  return env.masterSql !== null;
}

export function runMasterSeedScript(fileName: string, variables: Record<string, string> = {}): string {
  if (!env.masterSql) {
    throw new Error('LOCAL_SQL_SERVER / MASTER_SQL_DATABASE are not set, or ENV is not local.');
  }

  return execFileSync('sqlcmd', ['-S', env.masterSql.server, '-d', env.masterSql.database, '-E', '-C', '-I', '-b', '-i', path.join(SEED_DIR, fileName)], {
    encoding: 'utf8',
    env: { ...process.env, ...variables },
  });
}

export function canUseDriversDb(): boolean {
  return env.driversSql !== null;
}

export function runDriversSeedScript(fileName: string, variables: Record<string, string> = {}): string {
  if (!env.driversSql) {
    throw new Error('LOCAL_SQL_SERVER / DRIVERS_SQL_DATABASE are not set, or ENV is not local.');
  }

  return execFileSync('sqlcmd', ['-S', env.driversSql.server, '-d', env.driversSql.database, '-E', '-C', '-I', '-b', '-i', path.join(SEED_DIR, fileName)], {
    encoding: 'utf8',
    env: { ...process.env, ...variables },
  });
}

export function queryDriversDb(query: string): string | null {
  if (!env.driversSql) {
    throw new Error('LOCAL_SQL_SERVER / DRIVERS_SQL_DATABASE are not set, or ENV is not local.');
  }

  return runQuery(env.driversSql, query);
}

/**
 * QC-902 one list (DRIVERS 027-030) renamed HostID_FK to HostUUID, UserID_FK to UserUUID (DriverUserUUID on
 * app.OrderAssignments and app.Messages) and app.Hosts.Name to HostName. Specs build their DRIVERS SQL from these names so
 * they run against a migrated database and the un-migrated shared one alike.
 */
export interface DriversColumns {
  migrated: boolean;
  user: string;
  driverUser: string;
  host: string;
  hostKey: string;
  hostName: string;
  text(column: string): string;
}

let driversColumnsCache: DriversColumns | null = null;

export function driversColumns(): DriversColumns {
  if (driversColumnsCache) return driversColumnsCache;
  const migrated = queryDriversDb(`SELECT CASE WHEN COL_LENGTH(N'app.DriverHostLinks', N'UserUUID') IS NULL THEN 0 ELSE 1 END`) === '1';
  driversColumnsCache = migrated
    ? {
        migrated,
        user: 'UserUUID',
        driverUser: 'DriverUserUUID',
        host: 'HostUUID',
        hostKey: 'HostUUID',
        hostName: 'HostName',
        text: (column) => `LOWER(CONVERT(nvarchar(36), ${column}))`,
      }
    : { migrated, user: 'UserID_FK', driverUser: 'UserID_FK', host: 'HostID_FK', hostKey: 'HostID', hostName: 'Name', text: (column) => column };
  return driversColumnsCache;
}

export interface ChangeLogMark {
  lastId: number;
}

export function markChangeLogs(): ChangeLogMark {
  return { lastId: Number(queryMasterDb('SELECT ISNULL(MAX(ChangeLogID), 0) FROM app.ChangeLogs')) };
}

export function removeChangeLogsSince(mark: ChangeLogMark, adminEmail: string): void {
  queryMasterDb(`DELETE app.ChangeLogs WHERE ChangeLogID > ${mark.lastId} AND CreatedBy = N'${adminEmail.replace(/'/g, "''")}'`);
}

export function queryMasterDb(query: string): string | null {
  if (!env.masterSql) {
    throw new Error('LOCAL_SQL_SERVER / MASTER_SQL_DATABASE are not set, or ENV is not local.');
  }

  return runQuery(env.masterSql, query);
}

export function queryBinaryValues(database: 'host' | 'drivers', column: string, fromWhere: string): Buffer[] {
  const sql = database === 'host' ? env.localSql : env.driversSql;
  if (!sql) {
    throw new Error(`The ${database} local database is not set, or ENV is not local.`);
  }

  const output = execFileSync(
    'sqlcmd',
    [
      '-S',
      sql.server,
      '-d',
      sql.database,
      '-E',
      '-C',
      '-I',
      '-b',
      '-y',
      '0',
      '-Q',
      `SET NOCOUNT ON; SELECT CONVERT(varchar(max), ${column}, 2) FROM ${fromWhere}`,
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );

  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^([0-9A-F]{2})+$/.test(line) && line.length >= 16)
    .map((line) => Buffer.from(line, 'hex'));
}

export function queryUnicodeText(column: string, fromWhere: string): string | null {
  if (!env.localSql) {
    throw new Error('LOCAL_SQL_SERVER / LOCAL_SQL_DATABASE are not set, or ENV is not local.');
  }

  const output = execFileSync(
    'sqlcmd',
    [
      '-S',
      env.localSql.server,
      '-d',
      env.localSql.database,
      '-E',
      '-C',
      '-I',
      '-b',
      '-y',
      '0',
      '-Q',
      `SET NOCOUNT ON; SELECT CONCAT('HEX:', ISNULL(CONVERT(varchar(max), CAST(${column} AS varbinary(max)), 2), 'NULL'))` + ` FROM ${fromWhere}`,
    ],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );

  const value = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith('HEX:'))
    ?.slice(4);
  if (value === undefined || value === 'NULL') return null;
  return Buffer.from(value, 'hex').toString('utf16le');
}

function runQuery(sql: LocalSql, query: string): string | null {
  const output = execFileSync('sqlcmd', ['-S', sql.server, '-d', sql.database, '-E', '-C', '-I', '-b', '-h', '-1', '-W', '-Q', `SET NOCOUNT ON; ${query}`], {
    encoding: 'utf8',
  }).trim();

  return output === '' || output === 'NULL' ? null : output;
}

export interface IdentityPasswordSnapshot {
  passwordHash: string | null;
  securityStamp: string | null;
  passwordResetFlag: number;
}

export function snapshotIdentityPassword(where: string): IdentityPasswordSnapshot {
  return {
    passwordHash: queryIdentityDb(`SELECT PasswordHash FROM auth.Users WHERE ${where}`),
    securityStamp: queryIdentityDb(`SELECT SecurityStamp FROM auth.Users WHERE ${where}`),
    passwordResetFlag: Number(queryIdentityDb(`SELECT CAST(PasswordResetFlag AS int) FROM auth.Users WHERE ${where}`)),
  };
}

export function restoreIdentityPassword(where: string, snapshot: IdentityPasswordSnapshot): void {
  queryIdentityDb(
    `UPDATE auth.Users SET PasswordHash = ${sqlText(snapshot.passwordHash)}, SecurityStamp = ${sqlText(snapshot.securityStamp)}, PasswordResetFlag = ${snapshot.passwordResetFlag} WHERE ${where}`,
  );
}

function sqlText(value: string | null): string {
  return value === null ? 'NULL' : `N'${value.replace(/'/g, "''")}'`;
}

/**
 * A SQL predicate: the column starts with the text. The Host appends the sender's first name to a typed Dispatch
 * message (QC-1212), so the stored body is longer than what was typed.
 */
export function sqlStartsWith(column: string, text: string): string {
  return `CHARINDEX(N'${text.replace(/'/g, "''")}', ${column}) = 1`;
}
