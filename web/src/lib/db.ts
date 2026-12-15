import postgres from 'postgres';
import { env } from './env';

let sql: postgres.Sql | undefined;

/** Direct Postgres for money changes: real transactions and row locks, which supabase-js cannot do. Server only. */
export function db(): postgres.Sql {
  return (sql ??= postgres(env().DATABASE_URL, { max: 10, idle_timeout: 20, prepare: false }));
}
