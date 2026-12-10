import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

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
