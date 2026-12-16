import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Download, RotateCcw, Trash2, Upload } from 'lucide-react';
import { ApiError, api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm';
import { Input } from '@/components/ui/form';
import { Badge, Card, EmptyState, ErrorState, PageHeader, Spinner } from '@/components/ui/misc';

interface Backup { name: string; createdAt: string; sizeBytes: number; weekly: boolean; reason: string; pgVersion: string | null }
interface BackupList { items: Backup[]; config: { intervalHours: number; keepDaily: number; keepWeekly: number; uploadMaxMb: number; pgDump: string | null } }

const REASON: Record<string, string> = { manual: 'Manual', terjadwal: 'Terjadwal', 'sebelum-restore': 'Pengaman sebelum pemulihan' };
const formatSize = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : b >= 1024 ** 2 ? `${(b / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : 'Terjadi kesalahan');

export function BackupPage() {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [restoreTarget, setRestoreTarget] = useState<Backup | null>(null);
  const [confirmText, setConfirmText] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<Backup | null>(null);
  const [restored, setRestored] = useState(false);

  const q = useQuery({ queryKey: ['backups'], queryFn: async () => (await api.get<BackupList>('/backups')).data });
  const refresh = () => qc.invalidateQueries({ queryKey: ['backups'] });

  const create = useMutation({
    mutationFn: () => api.post<Backup>('/backups'),
    onSuccess: async (r) => { toast.success(`Backup ${r.data.name} dibuat`); await refresh(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const upload = useMutation({
    mutationFn: (f: File) => { const fd = new FormData(); fd.append('file', f); return api.upload<Backup>('/backups/upload', fd); },
    onSuccess: async (r) => { toast.success(`Backup ${r.data.name} diunggah dan diverifikasi`); await refresh(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const restore = useMutation({
    mutationFn: (name: string) => api.post(`/backups/${name}/restore`, { confirm: 'PULIHKAN' }),
    onSuccess: () => { setRestoreTarget(null); setRestored(true); setTimeout(() => { window.location.href = '/login'; }, 6000); },
    onError: (e) => toast.error(errMsg(e)),
  });

  if (restored) {
    return (
      <div className="max-w-2xl">
        <PageHeader title="Pemulihan selesai" description="Data berhasil dipulihkan. Aplikasi sedang dimulai ulang; Anda akan diarahkan ke halaman login." />
        <Spinner label="Mengarahkan ke halaman login…" />
      </div>
    );
  }

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Backup dan Pemulihan"
        description="Backup berisi seluruh database dan file privat. Simpan salinannya di luar server (unduh) agar aman dari kerusakan server."
        actions={
          <>
            <input ref={fileRef} type="file" accept=".tar,application/x-tar" hidden aria-label="Pilih berkas backup" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload.mutate(f); }} />
            <Button variant="secondary" disabled={upload.isPending} onClick={() => fileRef.current?.click()}><Upload className="size-4" aria-hidden />{upload.isPending ? 'Mengunggah…' : 'Unggah backup'}</Button>
            <Button disabled={create.isPending || q.data?.config.pgDump === null} onClick={() => create.mutate()}>{create.isPending ? 'Membuat backup…' : 'Buat backup sekarang'}</Button>
          </>
        }
      />
      {q.isPending ? <Spinner /> : q.isError ? <ErrorState message={errMsg(q.error)} onRetry={() => q.refetch()} /> : (
        <div className="flex flex-col gap-4">
          {q.data.config.pgDump === null && (
            <p role="alert" className="rounded-control border border-danger-ink/30 bg-danger-wash px-3 py-2 text-sm text-danger-ink">Perintah pg_dump tidak tersedia di server, sehingga backup tidak dapat dibuat.</p>
          )}
          <p className="text-sm text-muted">
            {q.data.config.intervalHours > 0 ? `Backup otomatis tiap ${q.data.config.intervalHours} jam` : 'Backup otomatis dimatikan'} · simpan {q.data.config.keepDaily} terbaru + {q.data.config.keepWeekly} mingguan (Minggu) · unggahan maksimal {q.data.config.uploadMaxMb} MB
          </p>
          {q.data.items.length === 0 ? (
            <EmptyState title="Belum ada backup" description="Klik Buat backup sekarang, atau tunggu backup otomatis berikutnya." />
          ) : (
            <Card>
              <ul className="divide-y divide-line">
                {q.data.items.map((b) => (
                  <li key={b.name} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-sm text-ink">{b.name}</p>
                      <p className="text-xs text-muted">{formatDateTime(b.createdAt)} · {formatSize(b.sizeBytes)} · {REASON[b.reason] ?? b.reason}</p>
                    </div>
                    {b.weekly && <Badge tone="info">Mingguan</Badge>}
                    <Button asChild variant="secondary" size="sm"><a href={`/api/v1/backups/${b.name}/download`} download><Download className="size-4" aria-hidden />Unduh</a></Button>
                    <Button variant="secondary" size="sm" onClick={() => { setConfirmText(''); setRestoreTarget(b); }}><RotateCcw className="size-4" aria-hidden />Pulihkan</Button>
                    <Button variant="ghost" size="icon" aria-label={`Hapus ${b.name}`} onClick={() => setDeleteTarget(b)}><Trash2 className="size-4" aria-hidden /></Button>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}

      <Dialog
        open={!!restoreTarget}
        onOpenChange={(o) => { if (!o && !restore.isPending) setRestoreTarget(null); }}
        title="Pulihkan backup"
        description={restoreTarget ? `${restoreTarget.name} (${formatDateTime(restoreTarget.createdAt)})` : undefined}
        footer={
          <>
            <Button variant="secondary" disabled={restore.isPending} onClick={() => setRestoreTarget(null)}>Batal</Button>
            <Button variant="danger" disabled={confirmText !== 'PULIHKAN' || restore.isPending} onClick={() => restoreTarget && restore.mutate(restoreTarget.name)}>{restore.isPending ? 'Memulihkan…' : 'Pulihkan sekarang'}</Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-sm">
          <p>Seluruh data dan file saat ini akan <strong>diganti</strong> dengan isi backup ini, termasuk akun dan sesi login. Sebelum memulihkan, sistem otomatis membuat backup pengaman kondisi saat ini. Selama proses, aplikasi tidak dapat dipakai pengguna lain dan akan dimulai ulang.</p>
          <label className="flex flex-col gap-1">
            <span>Ketik <span className="font-mono font-semibold">PULIHKAN</span> untuk melanjutkan</span>
            <Input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} autoComplete="off" />
          </label>
        </div>
      </Dialog>

      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title="Hapus backup?"
        description={deleteTarget ? `${deleteTarget.name} akan dihapus permanen dari server.` : ''}
        confirmLabel="Hapus"
        danger
        onConfirm={async () => {
          try { await api.delete(`/backups/${deleteTarget!.name}`); toast.success('Backup dihapus'); await refresh(); }
          catch (e) { toast.error(errMsg(e)); throw e; }
        }}
      />
    </div>
  );
}
