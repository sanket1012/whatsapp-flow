import mysql from "mysql2/promise";
import { readFile } from "fs/promises";
import path from "path";
import { parse as yamlParse } from "yaml";

// Persist pool across Next.js HMR module re-evaluations in dev mode
const g = global as typeof global & {
  _mysqlPool?: mysql.Pool;
  _mysqlCfg?: Record<string, string | number>;
};

async function loadConfig(): Promise<Record<string, string | number>> {
  if (g._mysqlCfg) return g._mysqlCfg;
  const cfgPath = path.resolve(process.cwd(), `../config_${process.env.APP_ENV ?? "stage"}.yaml`);
  const raw = await readFile(cfgPath, "utf-8");
  g._mysqlCfg = yamlParse(raw) as Record<string, string | number>;
  return g._mysqlCfg;
}

function buildPool(cfg: Record<string, string | number>): mysql.Pool {
  // mysql2 resolves "localhost" as ::1 (IPv6) on Linux, but MySQL only
  // binds to 127.0.0.1 (IPv4). Always use 127.0.0.1 explicitly.
  const rawHost = String(cfg.MYSQL_HOST ?? "127.0.0.1");
  const host = rawHost === "localhost" ? "127.0.0.1" : rawHost;
  const pool = mysql.createPool({
    host,
    port:               Number(cfg.MYSQL_PORT ?? 3306),
    user:               String(cfg.MYSQL_USER),
    password:           String(cfg.MYSQL_PASSWORD),
    database:           String(cfg.MYSQL_DB),
    waitForConnections: true,
    connectionLimit:    20,
    queueLimit:         50,
    connectTimeout:     10_000,
  });
  // NOW()/defaults in IST, as on stage.
  pool.on("connection", (conn) => { conn.query("SET time_zone = '+05:30'"); });
  return pool;
}

export async function getPool(): Promise<mysql.Pool> {
  const cfg = await loadConfig();
  if (!g._mysqlPool) {
    g._mysqlPool = buildPool(cfg);
  }

  // Verify the pool is alive; recreate if it has gone stale (e.g. server restart
  // between hot-reloads that left a pool pointing at ::1).
  try {
    const conn = await g._mysqlPool.getConnection();
    conn.release();
  } catch {
    g._mysqlPool = buildPool(cfg);
  }

  return g._mysqlPool;
}
