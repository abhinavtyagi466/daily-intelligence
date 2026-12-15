import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * An in-memory Postgres with every migration applied, as `supabase db push` would.
 * `member` is a dashboard operator, `reader` a second member and `nonMember` has no access.
 * Act as a signed-in user with `asUser(id, fn)`; act as the server with `asService(fn)`.
 */
export async function createTestDatabase() {
  const db = new PGlite();
  const member = randomUUID();
  const reader = randomUUID();
  const nonMember = randomUUID();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
    grant usage on schema auth to authenticated;
  `);
  for (const file of (await readdir("supabase/migrations")).filter((name) => name.endsWith(".sql")).sort()) {
    await db.exec(await readFile(`supabase/migrations/${file}`, "utf8"));
  }
  await db.query("insert into auth.users values ($1), ($2), ($3)", [member, reader, nonMember]);
  await db.query("insert into intelligence_private.memberships values ($1, 'operator'), ($2, 'reader')", [member, reader]);

  async function asService<T>(run: () => Promise<T>) {
    await db.exec("set role service_role");
    try { return await run(); } finally { await db.exec("reset role"); }
  }
  async function asUser<T>(id: string, run: () => Promise<T>) {
    await db.exec(`set role authenticated; set request.jwt.claim.sub = '${id}'`);
    try { return await run(); } finally { await db.exec("reset role; reset request.jwt.claim.sub"); }
  }
  return { db, member, reader, nonMember, asService, asUser };
}

/**
 * The slice of the Supabase client the runner uses, answered by PGlite: `rpc` with named arguments and the
 * direct update that closes a broken run. `broken` lists functions to answer as if they did not exist.
 */
export function rpcClient(db: PGlite, broken: string[] = []) {
  return {
    from(table: string) {
      let values: Record<string, unknown> = {};
      const filters: [string, unknown][] = [];
      const query = {
        update(next: Record<string, unknown>) { values = next; return query; },
        eq(column: string, value: unknown) { filters.push([column, value]); return query; },
        async then(resolve: (result: { error: unknown }) => void) {
          const columns = Object.keys(values);
          await db.query(`update public.${table} set ${columns.map((name, index) => `${name} = $${index + 1}`).join(", ")}
            where ${filters.map(([name], index) => `${name} = $${columns.length + index + 1}`).join(" and ")}`,
          [...columns.map((name) => Array.isArray(values[name]) ? JSON.stringify(values[name]) : values[name]), ...filters.map(([, value]) => value)]);
          resolve({ error: null });
        },
      };
      return query;
    },
    async rpc(name: string, args: Record<string, unknown>) {
      if (broken.includes(name)) return { data: null, error: { code: "PGRST202", message: "Function not found" } };
      const keys = Object.keys(args);
      try {
        const { rows } = await db.query<{ data: unknown }>(
          `select public.${name}(${keys.map((key, index) => `${key} => $${index + 1}`).join(", ")}) as data`,
          keys.map((key) => args[key]),
        );
        return { data: rows[0]?.data ?? null, error: null };
      } catch (error) {
        return { data: null, error: { code: (error as { code?: string }).code ?? "", message: String(error) } };
      }
    },
  } as unknown as SupabaseClient;
}
