import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Env } from '../../config/env';
import { badRequest, conflict, notFound, unprocessable } from '../../lib/errors';

/** Backup = satu folder `sima-AAAAMMDD-JJMMDD` berisi db.dump, storage.tar.gz, SHA256SUMS, MANIFEST (+ `weekly`). */
export const BACKUP_NAME = /^sima-\d{8}-\d{6}$/;
const FILES = ['db.dump', 'storage.tar.gz', 'SHA256SUMS', 'MANIFEST', 'weekly'];

export interface BackupInfo {
  name: string;
  createdAt: string;
  sizeBytes: number;
  weekly: boolean;
  reason: string;
  pgVersion: string | null;
}

let busy: string | null = null;
let maintenance = false;
/** Selama pemulihan berjalan, seluruh permintaan API lain ditolak (503). */
export const isMaintenance = () => maintenance;

async function exclusive<T>(label: string, fn: () => Promise<T>): Promise<T> {
  if (busy) throw conflict(`Operasi backup lain sedang berjalan (${busy}). Coba lagi sebentar lagi.`);
  busy = label;
  try {
    return await fn();
  } finally {
    busy = null;
  }
}

interface RunResult { code: number; stdout: string; stderr: string }

function run(env: Env, cmd: string, args: string[], opts: { dbEnv?: boolean } = {}): Promise<RunResult> {
  const bin = ['pg_dump', 'pg_restore'].includes(cmd) && env.PG_BIN_DIR ? path.join(env.PG_BIN_DIR, cmd) : cmd;
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env: opts.dbEnv ? { ...process.env, ...pgEnv(env) } : process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout!.on('data', (d) => { stdout = (stdout + d).slice(-4000); });
    child.stderr!.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    child.on('error', (err) => reject((err as NodeJS.ErrnoException).code === 'ENOENT' ? unprocessable(`Perintah "${cmd}" tidak ditemukan di server`) : err));
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

function pgEnv(env: Env) {
  const u = new URL(env.DATABASE_URL);
  return {
    PGHOST: u.hostname,
    PGPORT: u.port || '5432',
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
  };
}

async function must(label: string, r: Promise<RunResult>) {
  const res = await r;
  if (res.code !== 0) throw unprocessable(`${label} gagal: ${res.stderr.trim().split('\n').slice(-3).join(' ') || `kode ${res.code}`}`);
  return res;
}

const two = (n: number) => String(n).padStart(2, '0');
const stamp = (d: Date) => `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
const sha256 = (file: string) => new Promise<string>((res, rej) => {
  const h = createHash('sha256');
  createReadStream(file).on('data', (c) => h.update(c)).on('error', rej).on('end', () => res(h.digest('hex')));
});

const backupDir = (env: Env) => path.resolve(env.BACKUP_DIR);
const pathOf = (env: Env, name: string) => {
  if (!BACKUP_NAME.test(name)) throw badRequest('Nama backup tidak valid');
  return path.join(backupDir(env), name);
};

async function dirSize(dir: string) {
  let total = 0;
  for (const f of await readdir(dir)) total += (await stat(path.join(dir, f))).size;
  return total;
}

async function readManifest(dir: string): Promise<Record<string, string>> {
  const text = await readFile(path.join(dir, 'MANIFEST'), 'utf8').catch(() => '');
  return Object.fromEntries(text.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
}

/** Memverifikasi checksum dan keterbacaan dump. Melempar 422 bila backup rusak. */
async function verify(env: Env, dir: string) {
  const sums = await readFile(path.join(dir, 'SHA256SUMS'), 'utf8').catch(() => '');
  const expected = new Map(sums.split('\n').filter(Boolean).map((l) => [l.slice(66).trim(), l.slice(0, 64)]));
  for (const f of ['db.dump', 'storage.tar.gz']) {
    const want = expected.get(f);
    if (!want) throw unprocessable(`Backup tidak lengkap: checksum ${f} tidak ada`);
    if ((await sha256(path.join(dir, f)).catch(() => '')) !== want) throw unprocessable(`Checksum ${f} tidak cocok; backup rusak`);
  }
  await must('Pembacaan dump', run(env, 'pg_restore', ['--list', path.join(dir, 'db.dump')]));
  await must('Pembacaan arsip file', run(env, 'tar', ['-tzf', path.join(dir, 'storage.tar.gz')]));
}

export async function listBackups(env: Env): Promise<BackupInfo[]> {
  const root = backupDir(env);
  const names = (await readdir(root).catch(() => [])).filter((n) => BACKUP_NAME.test(n)).sort().reverse();
  const out: BackupInfo[] = [];
  for (const name of names) {
    const dir = path.join(root, name);
    const m = await readManifest(dir);
    out.push({
      name,
      createdAt: m.dibuat_iso ?? (await stat(dir)).mtime.toISOString(),
      sizeBytes: await dirSize(dir),
      weekly: await stat(path.join(dir, 'weekly')).then(() => true, () => false),
      reason: m.alasan ?? 'manual',
      pgVersion: m.pg_dump ?? null,
    });
  }
  return out;
}

export async function pgToolsAvailable(env: Env) {
  const r = await run(env, 'pg_dump', ['--version']).catch(() => null);
  return r?.code === 0 ? r.stdout.trim() : null;
}

async function applyRetention(env: Env) {
  const root = backupDir(env);
  const names = (await readdir(root)).filter((n) => BACKUP_NAME.test(n)).sort().reverse();
  let n = 0;
  let w = 0;
  for (const name of names) {
    n += 1;
    if (n <= env.KEEP_DAILY) continue;
    if (await stat(path.join(root, name, 'weekly')).then(() => true, () => false)) {
      w += 1;
      if (w <= env.KEEP_WEEKLY) continue;
    }
    await rm(path.join(root, name), { recursive: true, force: true });
  }
}

/** Membuat backup baru. Ditulis ke folder sementara dan baru diganti namanya setelah lolos verifikasi. */
export function createBackup(env: Env, reason = 'manual') {
  return exclusive('membuat backup', async () => {
    const root = backupDir(env);
    await mkdir(root, { recursive: true });
    const now = new Date();
    let name = `sima-${stamp(now)}`;
    // Dua backup dalam detik yang sama: nama digeser ke detik berikutnya agar tidak menimpa.
    for (let i = 0; i < 60 && (await stat(path.join(root, name)).then(() => true, () => false)); i++) name = `sima-${stamp(new Date(now.getTime() + (i + 1) * 1000))}`;
    const final = path.join(root, name);
    const tmp = path.join(root, `.partial-${name}-${process.pid}`);
    await mkdir(tmp, { recursive: true });
    try {
      await must('pg_dump', run(env, 'pg_dump', ['--format=custom', '--no-owner', `--file=${path.join(tmp, 'db.dump')}`], { dbEnv: true }));
      await must('Pembacaan dump', run(env, 'pg_restore', ['--list', path.join(tmp, 'db.dump')]));
      const storage = path.resolve(env.STORAGE_DIR);
      await mkdir(storage, { recursive: true });
      await must('Pengarsipan file', run(env, 'tar', ['-C', storage, '-czf', path.join(tmp, 'storage.tar.gz'), '.']));
      await must('Verifikasi arsip file', run(env, 'tar', ['-tzf', path.join(tmp, 'storage.tar.gz')]));
      const sums = `${await sha256(path.join(tmp, 'db.dump'))}  db.dump\n${await sha256(path.join(tmp, 'storage.tar.gz'))}  storage.tar.gz\n`;
      await writeFile(path.join(tmp, 'SHA256SUMS'), sums);
      const version = (await run(env, 'pg_dump', ['--version'])).stdout.trim();
      await writeFile(path.join(tmp, 'MANIFEST'), `dibuat=${stamp(now)}\ndibuat_iso=${now.toISOString()}\ndatabase=${pgEnv(env).PGDATABASE}\nalasan=${reason}\npg_dump=${version}\n`);
      if (now.getDay() === 0) await writeFile(path.join(tmp, 'weekly'), '');
      await rename(tmp, final);
    } catch (err) {
      await rm(tmp, { recursive: true, force: true });
      throw err;
    }
    await applyRetention(env).catch(() => undefined);
    return (await listBackups(env)).find((b) => b.name === name)!;
  });
}

export function deleteBackup(env: Env, name: string) {
  return exclusive('menghapus backup', async () => {
    const dir = pathOf(env, name);
    if (!(await stat(dir).catch(() => null))) throw notFound('Backup tidak ditemukan');
    await rm(dir, { recursive: true, force: true });
  });
}

/** Arsip tar (tanpa kompresi tambahan) dari satu backup, untuk diunduh. */
export async function openBackupArchive(env: Env, name: string) {
  const dir = pathOf(env, name);
  if (!(await stat(dir).catch(() => null))) throw notFound('Backup tidak ditemukan');
  const child = spawn('tar', ['-C', backupDir(env), '-cf', '-', name], { stdio: ['ignore', 'pipe', 'ignore'] });
  return child.stdout;
}

/** Menerima arsip tar hasil unduhan dan menyimpannya sebagai backup baru setelah diverifikasi penuh. */
export function importBackupArchive(env: Env, file: string) {
  return exclusive('mengunggah backup', async () => {
    const root = backupDir(env);
    await mkdir(root, { recursive: true });
    const list = await must('Pembacaan arsip', run(env, 'tar', ['-tf', file]));
    const entries = list.stdout.split('\n').filter(Boolean).map((e) => e.replace(/^\.\//, '').replace(/\/$/, ''));
    const names = new Set(entries.map((e) => e.split('/')[0]!));
    if (names.size !== 1 || !BACKUP_NAME.test([...names][0]!)) throw unprocessable('Arsip bukan backup SIMA (struktur tidak dikenal)');
    const name = [...names][0]!;
    const allowed = new Set([name, ...FILES.map((f) => `${name}/${f}`)]);
    if (entries.some((e) => !allowed.has(e))) throw unprocessable('Arsip memuat berkas yang tidak dikenal');
    if (await stat(path.join(root, name)).then(() => true, () => false)) throw conflict('Backup dengan nama itu sudah ada');
    const tmp = path.join(root, `.upload-${name}-${process.pid}`);
    await mkdir(tmp, { recursive: true });
    try {
      await must('Ekstraksi arsip', run(env, 'tar', ['-C', tmp, '-xf', file, '--no-same-owner']));
      await verify(env, path.join(tmp, name));
      await rename(path.join(tmp, name), path.join(root, name));
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
    return (await listBackups(env)).find((b) => b.name === name)!;
  });
}

export interface RestoreResult { restored: string; safetyBackup: string | null }

/**
 * Memulihkan database dan file dari backup. Langkah:
 * verifikasi → backup pengaman kondisi saat ini → mode pemeliharaan → pg_restore (satu transaksi) → ganti isi folder file.
 * Kegagalan pg_restore membatalkan transaksi sehingga database tetap seperti semula.
 */
export async function restoreBackup(env: Env, name: string): Promise<RestoreResult> {
  const dir = pathOf(env, name);
  if (!(await stat(dir).catch(() => null))) throw notFound('Backup tidak ditemukan');
  await verify(env, dir);
  const safety = await createBackup(env, 'sebelum-restore');
  return exclusive('memulihkan backup', async () => {
    maintenance = true;
    try {
      await must('pg_restore', run(env, 'pg_restore', ['--clean', '--if-exists', '--no-owner', '--single-transaction', '--exit-on-error', '-d', pgEnv(env).PGDATABASE, path.join(dir, 'db.dump')], { dbEnv: true }));
      const storage = path.resolve(env.STORAGE_DIR);
      await mkdir(storage, { recursive: true });
      for (const f of await readdir(storage)) await rm(path.join(storage, f), { recursive: true, force: true });
      await must('Ekstraksi file', run(env, 'tar', ['-C', storage, '-xzf', path.join(dir, 'storage.tar.gz'), '--no-same-owner']));
    } finally {
      maintenance = false;
    }
    return { restored: name, safetyBackup: safety.name };
  });
}

/** Backup terjadwal: pertama 5 menit setelah start, lalu tiap BACKUP_INTERVAL_HOURS jam. Kegagalan dicatat, tidak menghentikan server. */
export function startBackupScheduler(env: Env, log: { info: (o: object, m: string) => void; error: (o: object, m: string) => void }) {
  if (env.BACKUP_INTERVAL_HOURS <= 0) return null;
  const tick = () => createBackup(env, 'terjadwal').then((b) => log.info({ backup: b.name }, 'backup terjadwal selesai'), (err) => log.error({ err }, 'backup terjadwal gagal'));
  const first = setTimeout(() => { void tick(); }, 5 * 60 * 1000);
  const timer = setInterval(() => { void tick(); }, env.BACKUP_INTERVAL_HOURS * 3600 * 1000);
  first.unref();
  timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
