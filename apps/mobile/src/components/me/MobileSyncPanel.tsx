/**
 * 移动端 WebDAV 跨端增量同步面板（与桌面端 VaultSyncPanel 协议与体验对齐）。
 *
 * - 与桌面端共用完全相同的远端路径（`<remoteDir>/.lumir/{db.json,sync-manifest.json,assets,annotations}`）；
 * - Android 原生客户端走 OkHttp 原生插件，直连坚果云 / Nextcloud / Alist / 群晖 NAS 无 CORS 限制；
 * - 多端并发修改时自动保留云端冲突副本与拉取前快照，支持随时一键回滚。
 */

import { useEffect, useState } from 'react';
import { useApp, useConciseMode } from '@/app/store';
import { Icon } from '@/components/Icon';
import { Button, Input, Segmented, cn } from '@/components/ui';
import {
  DEFAULT_WEBDAV_CONFIG,
  S3_PRESETS,
  WEBDAV_PRESETS,
  isRemoteSyncConfigured,
  listSyncBackups,
  loadLocalSyncState,
  loadWebDavConfig,
  readSyncBackup,
  remoteSyncProviderLabel,
  saveWebDavConfig,
  testRemoteSyncConnection,
  type SyncBackupInfo,
  type SyncProvider,
  type WebDavConfig,
} from '@/data/mobileWebdav';
import { isNativeRuntime } from '@/lib/share';

function formatSyncTime(ts: number | null): string {
  if (!ts) return '尚未同步';
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatBackupTime(ts: number): string {
  if (!ts) return '未知时间';
  const d = new Date(ts);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${mo}-${da} ${hh}:${mm}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const BACKUP_KIND_META: Record<SyncBackupInfo['kind'], { label: string; tone: string }> = {
  conflict: { label: '冲突副本', tone: 'bg-rose-50 text-rose-600' },
  'pre-pull': { label: '拉取前快照', tone: 'bg-amber-50 text-amber-700' },
  other: { label: '历史快照', tone: 'bg-black/[0.05] text-ink-600' },
};

export function MobileSyncPanel() {
  const { state, actions } = useApp();
  const concise = useConciseMode();
  const native = isNativeRuntime();

  const [dav, setDav] = useState<WebDavConfig>(() => loadWebDavConfig());
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(() => {
    const s = loadLocalSyncState();
    return s.lastSyncedAt > 0 ? s.lastSyncedAt : null;
  });
  const [showPassword, setShowPassword] = useState(false);
  const [showS3Secret, setShowS3Secret] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const [backupsOpen, setBackupsOpen] = useState(false);
  const [backups, setBackups] = useState<SyncBackupInfo[]>([]);
  const [backupsLoading, setBackupsLoading] = useState(false);
  const [confirmRestoreFile, setConfirmRestoreFile] = useState<string | null>(null);
  const [restoringFile, setRestoringFile] = useState<string | null>(null);

  const effectiveLastSyncedAt = state.ui.webdavLastSyncedAt ?? lastSyncedAt;

  const refreshBackups = async () => {
    setBackupsLoading(true);
    try {
      const list = await listSyncBackups();
      setBackups(list);
    } finally {
      setBackupsLoading(false);
    }
  };

  useEffect(() => {
    if (state.ui.webdavLastSyncedAt) {
      setLastSyncedAt(state.ui.webdavLastSyncedAt);
    }
  }, [state.ui.webdavLastSyncedAt]);

  useEffect(() => {
    if (!backupsOpen) return;
    void refreshBackups();
  }, [backupsOpen, state.ui.webdavLastSyncedAt, state.ui.webdavSyncStatus]);

  const provider: SyncProvider = dav.provider === 's3' ? 's3' : 'webdav';
  const configured = isRemoteSyncConfigured(dav);
  const providerLabel = remoteSyncProviderLabel(dav);

  const handleSave = () => {
    const saved = saveWebDavConfig(dav);
    setDav(saved);
    actions.issueToast(`${providerLabel} 配置已保存到本机`);
  };

  const handleTest = async () => {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const msg = await testRemoteSyncConnection(dav);
      setTestResult({ ok: true, text: msg });
    } catch (err) {
      setTestResult({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSaveAndSync = async () => {
    const saved = saveWebDavConfig({ ...dav, enabled: true });
    setDav(saved);
    await actions.syncWebDav();
  };

  const handleRestoreSnapshot = async (fileName: string) => {
    if (restoringFile) return;
    if (confirmRestoreFile !== fileName) {
      setConfirmRestoreFile(fileName);
      return;
    }
    setRestoringFile(fileName);
    setConfirmRestoreFile(null);
    try {
      const raw = await readSyncBackup(fileName);
      const ok = actions.restoreBackup(raw);
      if (ok) {
        actions.issueToast(`已从快照 ${fileName} 恢复知识库`);
      }
    } catch (err) {
      actions.reportError(`恢复快照失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRestoringFile(null);
    }
  };

  const syncStatus = state.ui.webdavSyncStatus;
  const syncing = syncStatus === 'syncing';

  return (
    <div className="space-y-3 px-3.5 py-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-paper-deep text-accent-600">
            <Icon name="cloud" className="h-[17px] w-[17px]" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-body font-medium text-ink-800">{providerLabel} 跨端同步</p>
            <p className="truncate text-micro text-ink-400">
              {syncStatus === 'syncing'
                ? '正在同步…'
                : syncStatus === 'conflict'
                  ? '存在并发冲突，请处理'
                  : syncStatus === 'error'
                    ? '上次同步失败'
                    : effectiveLastSyncedAt
                      ? `上次同步 ${formatSyncTime(effectiveLastSyncedAt)}`
                      : '与 Lumir 桌面端共用同一远端目录'}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="rounded-full bg-paper-deep px-2 py-0.5 font-mono text-[10px] font-medium text-ink-500">
            gzip
          </span>
          {syncStatus !== 'idle' ? (
            <span
              className={cn(
                'shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium',
                syncStatus === 'synced'
                  ? 'bg-jade-50 text-jade-700'
                  : syncStatus === 'conflict' || syncStatus === 'error'
                    ? 'bg-rose-50 text-rose-600'
                    : 'bg-amber-50 text-amber-700',
              )}
            >
              {syncStatus === 'syncing'
                ? '同步中'
                : syncStatus === 'synced'
                  ? '已同步'
                  : syncStatus === 'conflict'
                    ? '冲突'
                    : '失败'}
            </span>
          ) : null}
        </div>
      </div>

      {/* 协议切换：WebDAV | S3 对象存储 */}
      <Segmented<SyncProvider>
        options={[
          { value: 'webdav', label: 'WebDAV' },
          { value: 's3', label: 'S3 对象存储' },
        ]}
        value={provider}
        onChange={(next) => {
          setDav((prev) => ({ ...prev, provider: next }));
          setTestResult(null);
        }}
        ariaLabel="同步协议"
        className="w-full [&>button]:min-h-9 [&>button]:flex-1"
      />

      {!concise ? (
        <p data-explain="" className="text-micro leading-relaxed text-ink-400">
          与电脑版填写相同的远端目录/前缀（默认 <code className="rounded bg-paper-deep px-1">LumirVault</code>），即可使用 gzip 压缩 + 三路自动合并无损同步全部卡片、视图、PDF 原件与手写墨迹。凭证仅存本机不上传。
        </p>
      ) : null}

      {!native && !concise ? (
        <p data-explain="" className="rounded-xl bg-amber-50/70 px-3 py-2 text-micro leading-relaxed text-amber-800">
          当前运行在浏览器模式：若连接未开启 CORS 的 WebDAV / S3 服务，请安装 Android 客户端或使用桌面客户端同步。
        </p>
      ) : null}

      {/* 快捷预设 */}
      {provider === 'webdav' ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {WEBDAV_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => {
                if (preset.url) setDav((prev) => ({ ...prev, url: preset.url }));
                setTestResult(null);
              }}
              title={preset.hint}
              className="press rounded-full border border-line bg-paper px-2.5 py-1 text-[11px] font-medium text-ink-600 hover:border-accent-400 hover:text-accent-700"
            >
              {preset.label}
            </button>
          ))}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          {S3_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => {
                setDav((prev) => ({
                  ...prev,
                  s3Endpoint: preset.endpoint || prev.s3Endpoint,
                  s3Region: preset.region || prev.s3Region,
                  s3ForcePathStyle: preset.forcePathStyle,
                }));
                setTestResult(null);
              }}
              title={preset.hint}
              className="press rounded-full border border-line bg-paper px-2.5 py-1 text-[11px] font-medium text-ink-600 hover:border-accent-400 hover:text-accent-700"
            >
              {preset.label}
            </button>
          ))}
        </div>
      )}

      {/* 表单 */}
      <div className="space-y-2.5 rounded-xl bg-paper-deep/65 p-3">
        {provider === 'webdav' ? (
          <>
            <label htmlFor="mobile-webdav-url" className="block">
              <span className="mb-1 block text-micro text-ink-500">WebDAV 服务器地址</span>
              <Input
                id="mobile-webdav-url"
                value={dav.url}
                onChange={(e) => {
                  setDav((prev) => ({ ...prev, url: e.target.value }));
                  setTestResult(null);
                }}
                placeholder="https://dav.jianguoyun.com/dav/"
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-caption"
              />
            </label>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label htmlFor="mobile-webdav-user" className="block">
                <span className="mb-1 block text-micro text-ink-500">用户名 / 账号</span>
                <Input
                  id="mobile-webdav-user"
                  value={dav.username}
                  onChange={(e) => setDav((prev) => ({ ...prev, username: e.target.value }))}
                  placeholder="name@example.com"
                  autoComplete="off"
                  spellCheck={false}
                  className="text-caption"
                />
              </label>

              <label htmlFor="mobile-webdav-pass" className="block">
                <span className="mb-1 block text-micro text-ink-500">应用专用密码</span>
                <div className="flex items-center gap-1.5">
                  <Input
                    id="mobile-webdav-pass"
                    type={showPassword ? 'text' : 'password'}
                    value={dav.password}
                    onChange={(e) => setDav((prev) => ({ ...prev, password: e.target.value }))}
                    placeholder="仅存本机，不上传"
                    autoComplete="off"
                    spellCheck={false}
                    className="font-mono text-caption"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                    className="press grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-surface text-ink-500 hover:text-ink-900"
                  >
                    <Icon name="eye" className="h-4 w-4" />
                  </button>
                </div>
              </label>
            </div>

            <label htmlFor="mobile-webdav-dir" className="block">
              <span className="mb-1 block text-micro text-ink-500">远端文件夹名</span>
              <Input
                id="mobile-webdav-dir"
                value={dav.remoteDir}
                onChange={(e) => setDav((prev) => ({ ...prev, remoteDir: e.target.value }))}
                placeholder={DEFAULT_WEBDAV_CONFIG.remoteDir}
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-caption"
              />
            </label>
          </>
        ) : (
          <>
            <label htmlFor="mobile-s3-endpoint" className="block">
              <span className="mb-1 block text-micro text-ink-500">S3 Endpoint 地址</span>
              <Input
                id="mobile-s3-endpoint"
                value={dav.s3Endpoint}
                onChange={(e) => {
                  setDav((prev) => ({ ...prev, s3Endpoint: e.target.value }));
                  setTestResult(null);
                }}
                placeholder="https://<account>.r2.cloudflarestorage.com"
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-caption"
              />
            </label>

            <div className="grid grid-cols-2 gap-2.5">
              <label htmlFor="mobile-s3-bucket" className="block">
                <span className="mb-1 block text-micro text-ink-500">Bucket 名称</span>
                <Input
                  id="mobile-s3-bucket"
                  value={dav.s3Bucket}
                  onChange={(e) => setDav((prev) => ({ ...prev, s3Bucket: e.target.value }))}
                  placeholder="my-lumir-vault"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono text-caption"
                />
              </label>

              <label htmlFor="mobile-s3-region" className="block">
                <span className="mb-1 block text-micro text-ink-500">Region 区域</span>
                <Input
                  id="mobile-s3-region"
                  value={dav.s3Region}
                  onChange={(e) => setDav((prev) => ({ ...prev, s3Region: e.target.value }))}
                  placeholder="auto / us-east-1"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono text-caption"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label htmlFor="mobile-s3-ak" className="block">
                <span className="mb-1 block text-micro text-ink-500">Access Key ID</span>
                <Input
                  id="mobile-s3-ak"
                  value={dav.s3AccessKeyId}
                  onChange={(e) => setDav((prev) => ({ ...prev, s3AccessKeyId: e.target.value }))}
                  placeholder="AKIA..."
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono text-caption"
                />
              </label>

              <label htmlFor="mobile-s3-sk" className="block">
                <span className="mb-1 block text-micro text-ink-500">Secret Access Key</span>
                <div className="flex items-center gap-1.5">
                  <Input
                    id="mobile-s3-sk"
                    type={showS3Secret ? 'text' : 'password'}
                    value={dav.s3SecretAccessKey}
                    onChange={(e) => setDav((prev) => ({ ...prev, s3SecretAccessKey: e.target.value }))}
                    placeholder="仅存本机，不上传"
                    autoComplete="off"
                    spellCheck={false}
                    className="font-mono text-caption"
                  />
                  <button
                    type="button"
                    onClick={() => setShowS3Secret((v) => !v)}
                    aria-label={showS3Secret ? '隐藏 Secret Key' : '显示 Secret Key'}
                    className="press grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-surface text-ink-500 hover:text-ink-900"
                  >
                    <Icon name="eye" className="h-4 w-4" />
                  </button>
                </div>
              </label>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label htmlFor="mobile-s3-prefix" className="block">
                <span className="mb-1 block text-micro text-ink-500">对象前缀 (Prefix)</span>
                <Input
                  id="mobile-s3-prefix"
                  value={dav.s3Prefix}
                  onChange={(e) => setDav((prev) => ({ ...prev, s3Prefix: e.target.value }))}
                  placeholder="LumirVault"
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono text-caption"
                />
              </label>

              <label className="flex cursor-pointer items-center gap-2 pt-5 text-caption text-ink-700">
                <input
                  type="checkbox"
                  checked={dav.s3ForcePathStyle}
                  onChange={(e) => setDav((prev) => ({ ...prev, s3ForcePathStyle: e.target.checked }))}
                  className="h-4 w-4 rounded border-line accent-accent-600"
                />
                <span>Path-Style 路径模式</span>
              </label>
            </div>
          </>
        )}

        {/* 三路自动合并与智能触发策略 */}
        <div className="space-y-2 border-t border-line-soft/80 pt-2.5">
          <label className="flex cursor-pointer items-center gap-2 text-caption text-ink-700">
            <input
              type="checkbox"
              checked={dav.autoMerge !== false}
              onChange={(e) => setDav((prev) => ({ ...prev, autoMerge: e.target.checked }))}
              className="h-4 w-4 rounded border-line accent-accent-600"
            />
            <span>三路自动合并（双端并发编辑自动合并卡片与字段）</span>
          </label>

          <label className="flex cursor-pointer items-center gap-2 text-caption text-ink-700">
            <input
              type="checkbox"
              checked={dav.enabled}
              onChange={(e) => setDav((prev) => ({ ...prev, enabled: e.target.checked }))}
              className="h-4 w-4 rounded border-line accent-accent-600"
            />
            <span>启用自动同步调度</span>
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label className="flex cursor-pointer items-center gap-2 text-micro text-ink-600">
              <input
                type="checkbox"
                checked={Boolean(dav.syncOnStartup)}
                onChange={(e) => setDav((prev) => ({ ...prev, syncOnStartup: e.target.checked }))}
                className="h-3.5 w-3.5 rounded border-line accent-accent-600"
              />
              <span>启动时自动拉取</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-micro text-ink-600">
              <input
                type="checkbox"
                checked={Boolean(dav.syncOnFocus)}
                onChange={(e) => setDav((prev) => ({ ...prev, syncOnFocus: e.target.checked }))}
                className="h-3.5 w-3.5 rounded border-line accent-accent-600"
              />
              <span>切回前台同步</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-micro text-ink-600">
              <input
                type="checkbox"
                checked={Boolean(dav.syncOnEdit)}
                onChange={(e) => setDav((prev) => ({ ...prev, syncOnEdit: e.target.checked }))}
                className="h-3.5 w-3.5 rounded border-line accent-accent-600"
              />
              <span>编辑后防抖推送</span>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <label htmlFor="mobile-webdav-interval" className="block">
              <span className="mb-1 block text-micro text-ink-500">定时同步间隔（分）</span>
              <Input
                id="mobile-webdav-interval"
                type="number"
                min={1}
                max={120}
                value={dav.autoSyncMinutes}
                onChange={(e) =>
                  setDav((prev) => ({
                    ...prev,
                    autoSyncMinutes: Math.max(1, Math.min(120, Number(e.target.value) || 5)),
                  }))
                }
                className="font-mono text-caption"
              />
            </label>
            <label htmlFor="mobile-sync-debounce" className="block">
              <span className="mb-1 block text-micro text-ink-500">编辑防抖（秒）</span>
              <Input
                id="mobile-sync-debounce"
                type="number"
                min={2}
                max={120}
                disabled={!dav.syncOnEdit}
                value={dav.editDebounceSeconds ?? 8}
                onChange={(e) =>
                  setDav((prev) => ({
                    ...prev,
                    editDebounceSeconds: Math.max(2, Math.min(120, Number(e.target.value) || 8)),
                  }))
                }
                className="font-mono text-caption"
              />
            </label>
          </div>
        </div>
      </div>

      {testResult ? (
        <p
          className={cn(
            'rounded-xl px-3 py-2 text-micro leading-relaxed',
            testResult.ok ? 'bg-jade-50 text-jade-700' : 'bg-rose-50 text-rose-600',
          )}
        >
          {testResult.text}
        </p>
      ) : null}

      {state.ui.webdavSyncMessage ? (
        <p className="text-micro leading-relaxed text-ink-500">最近状态：{state.ui.webdavSyncMessage}</p>
      ) : null}

      {syncStatus === 'conflict' ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50/75 p-3">
          <p className="flex items-center gap-1.5 text-caption font-semibold text-rose-700">
            <Icon name="alert" className="h-4 w-4" />
            检测到多端同时修改冲突
          </p>
          <p className="mt-1 text-micro leading-relaxed text-rose-700/90">
            {state.ui.webdavInkConflict
              ? '请先在两端导出完整备份。下方选择会覆盖所有冲突页的另一版墨迹，卡片仍按原规则合并。'
              : '请选择保留的知识库版本。强制推送或拉取会覆盖另一端的卡片和冲突页墨迹，请先导出备份。'}
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <Button
              variant="solid"
              size="sm"
              disabled={syncing}
              onClick={() => void actions.syncWebDav(state.ui.webdavInkConflict ? 'ink_local' : 'force_push')}
            >
              {state.ui.webdavInkConflict ? '保留本机墨迹' : '保留本机并强推'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={syncing}
              onClick={() => void actions.syncWebDav(state.ui.webdavInkConflict ? 'ink_remote' : 'force_pull')}
            >
              {state.ui.webdavInkConflict ? '保留云端墨迹' : '采用云端覆盖本机'}
            </Button>
          </div>
        </div>
      ) : null}

      {/* 操作按钮 */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="solid"
          size="sm"
          disabled={syncing || !configured}
          onClick={() => void handleSaveAndSync()}
        >
          <Icon name="refresh" className={cn('h-3.5 w-3.5', syncing && 'animate-spin')} />
          {syncing ? '同步中…' : '保存并立即同步'}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={testing || !configured}
          onClick={() => void handleTest()}
        >
          {testing ? '测试中…' : '测试连接'}
        </Button>
        <Button variant="ghost" size="sm" onClick={handleSave}>
          仅保存
        </Button>
      </div>

      {/* 历史同步快照与冲突副本 */}
      <div className="border-t border-line-soft pt-2.5">
        <button
          type="button"
          onClick={() => {
            setConfirmRestoreFile(null);
            setBackupsOpen((v) => !v);
          }}
          className="press flex w-full items-center justify-between py-1 text-left text-micro font-medium text-accent-600"
        >
          <span>{backupsOpen ? '收起同步快照与冲突副本' : '浏览同步快照与冲突副本'}</span>
          <Icon name={backupsOpen ? 'chevronDown' : 'chevronRight'} className="h-3.5 w-3.5" />
        </button>

        {backupsOpen ? (
          <div className="mt-2 space-y-1.5">
            {backupsLoading ? (
              <p className="text-micro text-ink-400">正在读取本机快照…</p>
            ) : backups.length === 0 ? (
              <p className="text-micro text-ink-400">
                暂无同步快照（每次从云端拉取前或发生并发冲突时会自动留存）。
              </p>
            ) : (
              backups.map((item) => {
                const meta = BACKUP_KIND_META[item.kind] ?? BACKUP_KIND_META.other;
                const confirming = confirmRestoreFile === item.fileName;
                const restoring = restoringFile === item.fileName;
                return (
                  <div
                    key={item.fileName}
                    className="flex items-center justify-between gap-2 rounded-xl border border-line-soft bg-paper px-2.5 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className={cn('rounded px-1.5 py-0.5 text-[10px] font-medium', meta.tone)}>
                          {meta.label}
                        </span>
                        <span className="truncate font-mono text-[11px] text-ink-800">{item.fileName}</span>
                      </div>
                      <p className="mt-0.5 text-[10.5px] text-ink-400">
                        {formatBackupTime(item.modifiedAt)} · {formatBytes(item.sizeBytes)}
                      </p>
                    </div>
                    <Button
                      variant={confirming ? 'danger' : 'outline'}
                      size="xs"
                      disabled={Boolean(restoringFile)}
                      onClick={() => void handleRestoreSnapshot(item.fileName)}
                    >
                      {restoring ? '恢复中…' : confirming ? '确认覆盖' : '恢复'}
                    </Button>
                  </div>
                );
              })
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
