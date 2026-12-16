import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const hasTools = ['pg_dump', 'pg_restore', 'tar'].every((c) => spawnSync(c, ['--version']).status === 0);
const work = mkdtempSync(path.join(tmpdir(), 'sima-backup-test-'));
const backupDir = path.join(work, 'backups');
const storageDir = path.join(work, 'storage');
process.env.BACKUP_DIR = backupDir;
process.env.STORAGE_DIR = storageDir;

const { call, getApp, seedBase, sessionFor } = await import('./app-helpers');
const { db, resetDb } = await import('./helpers');
type Session = Awaited<ReturnType<typeof sessionFor>>['session'];

let root: Session, adminInv: Session;

beforeAll(async () => {
  mkdirSync(storageDir, { recursive: true });
  await resetDb();
  await seedBase();
  root = (await sessionFor('SUPER_ADMIN')).session;
  adminInv = (await sessionFor('ADMIN_INVENTARIS')).session;
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

const multipart = (filename: string, content: Buffer) => {
  const boundary = '----simatest';
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/x-tar\r\n\r\n`),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { body, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
};
const upload = async (s: Session, filename: string, content: Buffer) => {
  const a = await getApp();
  const m = multipart(filename, content);
  const res = await a.inject({ method: 'POST', url: '/api/v1/backups/upload', headers: { cookie: s.cookie, 'x-csrf-token': s.csrf, ...m.headers }, payload: m.body });
  return { status: res.statusCode, body: res.json() };
};
const names = () => readdirSync(backupDir).filter((n) => n.startsWith('sima-')).sort();

describe.skipIf(!hasTools)('backup dan restore dari aplikasi', () => {
  it('hanya Super Admin (settings.manage) yang dapat mengakses', async () => {
    expect((await call('GET', '/backups')).status).toBe(401);
    for (const [m, u, body] of [['GET', '/backups'], ['POST', '/backups'], ['DELETE', '/backups/sima-20260101-000000'], ['GET', '/backups/sima-20260101-000000/download'], ['POST', '/backups/sima-20260101-000000/restore', { confirm: 'PULIHKAN' }]] as const) {
      expect((await call(m, u, { session: adminInv, body })).status, `${m} ${u}`).toBe(403);
    }
  });

  it('membuat backup yang lengkap dan terverifikasi', async () => {
    const r = await call('POST', '/backups', { session: root });
    expect(r.status).toBe(201);
    const dir = path.join(backupDir, r.body.data.name);
    for (const f of ['db.dump', 'storage.tar.gz', 'SHA256SUMS', 'MANIFEST']) expect(existsSync(path.join(dir, f)), f).toBe(true);
    const list = await call('GET', '/backups', { session: root });
    expect(list.body.data.items.map((b: { name: string }) => b.name)).toContain(r.body.data.name);
    expect(list.body.data.config.pgDump).toMatch(/pg_dump/);
    expect(await db.auditLog.count({ where: { action: 'BACKUP', entityId: r.body.data.name } })).toBe(1);
  });

  it('nama backup tidak valid ditolak (tanpa path traversal)', async () => {
    expect((await call('DELETE', '/backups/..%2F..%2Fetc', { session: root })).status).toBe(400);
    expect((await call('POST', '/backups/sima-20260101-000000/restore', { session: root, body: { confirm: 'PULIHKAN' } })).status).toBe(404);
  });

  it('restore memulihkan database dan file, menolak tanpa konfirmasi, dan membuat backup pengaman', async () => {
    await db.organization.updateMany({ data: { name: 'Nama Asli' } });
    writeFileSync(path.join(storageDir, 'asli.txt'), 'isi asli');
    const b = (await call('POST', '/backups', { session: root })).body.data.name as string;

    await db.organization.updateMany({ data: { name: 'Nama Berubah' } });
    rmSync(path.join(storageDir, 'asli.txt'));
    writeFileSync(path.join(storageDir, 'baru.txt'), 'harus hilang');

    expect((await call('POST', `/backups/${b}/restore`, { session: root, body: { confirm: 'ya' } })).status).toBe(400);
    expect((await db.organization.findFirstOrThrow()).name).toBe('Nama Berubah');

    const before = names().length;
    const r = await call('POST', `/backups/${b}/restore`, { session: root, body: { confirm: 'PULIHKAN' } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.restored).toBe(b);
    expect(names().length).toBe(before + 1); // backup pengaman
    expect((await db.organization.findFirstOrThrow()).name).toBe('Nama Asli');
    expect(readFileSync(path.join(storageDir, 'asli.txt'), 'utf8')).toBe('isi asli');
    expect(existsSync(path.join(storageDir, 'baru.txt'))).toBe(false);
    // Backup pengaman memuat kondisi sebelum pemulihan.
    const safety = r.body.data.safetyBackup as string;
    expect(readFileSync(path.join(backupDir, safety, 'MANIFEST'), 'utf8')).toContain('alasan=sebelum-restore');
    expect(await db.auditLog.count({ where: { action: 'RESTORE', entityId: b } })).toBe(1);
    // Trigger append-only tetap aktif pada hasil restore.
    await expect(db.$executeRawUnsafe(`UPDATE audit_logs SET action='X'`)).rejects.toThrow();
  });

  it('restore dari backup rusak ditolak dan data tidak berubah', async () => {
    const b = (await call('POST', '/backups', { session: root })).body.data.name as string;
    writeFileSync(path.join(backupDir, b, 'db.dump'), 'rusak');
    await db.organization.updateMany({ data: { name: 'Tetap' } });
    const r = await call('POST', `/backups/${b}/restore`, { session: root, body: { confirm: 'PULIHKAN' } });
    expect(r.status).toBe(422);
    expect((await db.organization.findFirstOrThrow()).name).toBe('Tetap');
  });

  it('unduh lalu unggah ulang menghasilkan backup yang sama; arsip tidak sah ditolak', async () => {
    const b = (await call('POST', '/backups', { session: root })).body.data.name as string;
    const a = await getApp();
    const dl = await a.inject({ method: 'GET', url: `/api/v1/backups/${b}/download`, headers: { cookie: root.cookie } });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-disposition']).toContain(`${b}.tar`);
    const tar = dl.rawPayload;

    expect((await upload(root, 'x.tar', tar)).status).toBe(409); // sudah ada
    expect((await call('DELETE', `/backups/${b}`, { session: root })).status).toBe(200);
    expect(names()).not.toContain(b);
    const up = await upload(root, `${b}.tar`, tar);
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(names()).toContain(b);

    expect((await upload(root, 'bukan.tar', Buffer.from('bukan arsip tar'))).status).toBe(422);
    expect((await upload(adminInv, `${b}.tar`, tar)).status).toBe(403);
  });

  it('retensi menghapus backup lama melebihi KEEP_DAILY', async () => {
    for (let i = 0; i < 9; i++) { // nama berurutan; jeda 1 detik tidak perlu karena folder lama dibuat manual
      const n = `sima-2020010${i + 1}-000000`;
      mkdirSync(path.join(backupDir, n), { recursive: true });
      writeFileSync(path.join(backupDir, n, 'MANIFEST'), 'x=1\n');
    }
    await call('POST', '/backups', { session: root });
    const daily = names().filter((n) => !existsSync(path.join(backupDir, n, 'weekly')));
    expect(daily.length).toBeLessThanOrEqual(7);
    expect(names().some((n) => n.startsWith('sima-2020'))).toBe(daily.some((n) => n.startsWith('sima-2020')));
  });
});
