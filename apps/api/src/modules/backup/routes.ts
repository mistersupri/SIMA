import type { FastifyInstance } from 'fastify';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import type { Env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { ok } from '../../lib/respond';
import { writeAudit } from '../../lib/audit';
import { badRequest } from '../../lib/errors';
import { requirePermission } from '../../plugins/auth';
import { createBackup, deleteBackup, importBackupArchive, listBackups, openBackupArchive, pgToolsAvailable, restoreBackup } from './service';

const restoreSchema = z.object({ confirm: z.literal('PULIHKAN', { error: 'Ketik PULIHKAN untuk melanjutkan' }) });

export const backupRoutes = (env: Env) => async (app: FastifyInstance) => {
  const guard = { preHandler: requirePermission('settings.manage') };

  app.get('/backups', guard, async () => {
    const [items, pgDump] = await Promise.all([listBackups(env), pgToolsAvailable(env)]);
    return ok({
      items,
      config: { intervalHours: env.BACKUP_INTERVAL_HOURS, keepDaily: env.KEEP_DAILY, keepWeekly: env.KEEP_WEEKLY, uploadMaxMb: env.BACKUP_UPLOAD_MAX_MB, pgDump },
    });
  });

  app.post('/backups', guard, async (req, reply) => {
    const backup = await createBackup(env, 'manual');
    await writeAudit(prisma, req, { action: 'BACKUP', entityType: 'Backup', entityId: backup.name, after: { name: backup.name, sizeBytes: backup.sizeBytes } });
    return reply.code(201).send(ok(backup, 'Backup berhasil dibuat'));
  });

  app.get('/backups/:name/download', guard, async (req, reply) => {
    const { name } = req.params as { name: string };
    const stream = await openBackupArchive(env, name);
    await writeAudit(prisma, req, { action: 'DOWNLOAD', entityType: 'Backup', entityId: name });
    return reply.header('content-type', 'application/x-tar').header('content-disposition', `attachment; filename="${name}.tar"`).header('cache-control', 'no-store').send(stream);
  });

  app.post('/backups/upload', guard, async (req, reply) => {
    const part = await req.file({ limits: { fileSize: env.BACKUP_UPLOAD_MAX_MB * 1024 * 1024 } });
    if (!part) throw badRequest('Berkas backup (.tar) wajib diunggah');
    const dir = await mkdtemp(path.join(tmpdir(), 'sima-upload-'));
    try {
      const file = path.join(dir, 'upload.tar');
      await pipeline(part.file, createWriteStream(file));
      if (part.file.truncated) throw badRequest(`Berkas melebihi batas ${env.BACKUP_UPLOAD_MAX_MB} MB`);
      const backup = await importBackupArchive(env, file);
      await writeAudit(prisma, req, { action: 'UPLOAD', entityType: 'Backup', entityId: backup.name, after: { name: backup.name } });
      return reply.code(201).send(ok(backup, 'Backup berhasil diunggah dan diverifikasi'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  app.delete('/backups/:name', guard, async (req) => {
    const { name } = req.params as { name: string };
    await deleteBackup(env, name);
    await writeAudit(prisma, req, { action: 'DELETE', entityType: 'Backup', entityId: name });
    return ok(null, 'Backup dihapus');
  });

  app.post('/backups/:name/restore', guard, async (req, reply) => {
    const { name } = req.params as { name: string };
    restoreSchema.parse(req.body);
    const actor = req.auth!.user;
    const result = await restoreBackup(env, name);
    // Catatan audit ditulis ke database hasil pemulihan; pelaku disimpan sebagai teks karena akunnya mungkin tidak ada di backup.
    await writeAudit(prisma, null, { action: 'RESTORE', entityType: 'Backup', entityId: name, after: { ...result, by: actor.email } }).catch(() => undefined);
    const restart = env.NODE_ENV === 'production';
    // Di produksi proses dimulai ulang agar migrasi (bila backup dari versi lebih lama) dan koneksi database bersih.
    if (restart) reply.raw.once('finish', () => setTimeout(() => process.kill(process.pid, 'SIGTERM'), 500).unref());
    return ok({ ...result, restarting: restart }, restart ? 'Pemulihan selesai. Aplikasi dimulai ulang; silakan login kembali.' : 'Pemulihan selesai. Silakan login kembali.');
  });
};
