use crate::vault::{
    atomic_write, lock_vault_io, now_millis, record_app_db_snapshot, require_vault_root, sha256_hex,
    write_sync_base_for_root, AssetMeta,
};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use reqwest::{Client, Method, StatusCode};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

const WEBDAV_CONFIG_FILE: &str = "lumir-webdav.json";
const GZIP_DB_THRESHOLD_BYTES: usize = 4096;
pub(crate) const MAX_RETRY_ATTEMPTS: u32 = 3;
const SIDECAR_CONCURRENCY: usize = 4;
static SYNC_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

pub fn is_sync_in_progress() -> bool {
    SYNC_IN_PROGRESS.load(Ordering::SeqCst)
}

fn default_true() -> bool {
    true
}

fn default_edit_debounce_seconds() -> u32 {
    20
}

fn default_provider() -> String {
    "webdav".to_string()
}

fn default_s3_region() -> String {
    "auto".to_string()
}

fn default_s3_prefix() -> String {
    "LumirVault".to_string()
}

fn gzip_compress(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(bytes)
        .map_err(|e| format!("压缩同步快照失败: {}", e))?;
    encoder
        .finish()
        .map_err(|e| format!("完成同步快照压缩失败: {}", e))
}

fn gzip_decompress(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut decoder = GzDecoder::new(bytes);
    let mut out = Vec::new();
    decoder
        .read_to_end(&mut out)
        .map_err(|e| format!("解压远端同步快照失败: {}", e))?;
    Ok(out)
}

pub(crate) fn is_retryable_status(status: StatusCode) -> bool {
    matches!(
        status,
        StatusCode::REQUEST_TIMEOUT
            | StatusCode::TOO_MANY_REQUESTS
            | StatusCode::INTERNAL_SERVER_ERROR
            | StatusCode::BAD_GATEWAY
            | StatusCode::SERVICE_UNAVAILABLE
            | StatusCode::GATEWAY_TIMEOUT
    )
}

pub(crate) fn retry_backoff_duration(attempt: u32, retry_after_header: Option<&str>) -> Duration {
    if let Some(raw) = retry_after_header {
        if let Ok(secs) = raw.trim().parse::<u64>() {
            return Duration::from_secs(secs.clamp(1, 5));
        }
    }
    match attempt {
        0 => Duration::from_millis(400),
        _ => Duration::from_millis(1200),
    }
}

struct SyncLockGuard;
impl SyncLockGuard {
    fn try_acquire() -> Result<Self, String> {
        if SYNC_IN_PROGRESS
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err("当前已有 WebDAV 同步任务正在进行，请稍候".to_string());
        }
        Ok(Self)
    }
}
impl Drop for SyncLockGuard {
    fn drop(&mut self) {
        SYNC_IN_PROGRESS.store(false, Ordering::SeqCst);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavConfig {
    pub enabled: bool,
    pub url: String,
    pub username: String,
    pub password: String,
    pub remote_dir: String,
    pub auto_sync_minutes: u32,
    #[serde(default = "default_true")]
    pub sync_on_startup: bool,
    #[serde(default = "default_true")]
    pub sync_on_edit: bool,
    #[serde(default = "default_edit_debounce_seconds")]
    pub edit_debounce_seconds: u32,
    #[serde(default = "default_true")]
    pub sync_on_focus: bool,
    #[serde(default = "default_true")]
    pub auto_merge: bool,
    /// "webdav" | "s3"
    #[serde(default = "default_provider")]
    pub provider: String,
    #[serde(default)]
    pub s3_endpoint: String,
    #[serde(default = "default_s3_region")]
    pub s3_region: String,
    #[serde(default)]
    pub s3_bucket: String,
    #[serde(default)]
    pub s3_access_key_id: String,
    #[serde(default)]
    pub s3_secret_access_key: String,
    #[serde(default = "default_s3_prefix")]
    pub s3_prefix: String,
    #[serde(default = "default_true")]
    pub s3_force_path_style: bool,
}

impl Default for WebDavConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            url: String::new(),
            username: String::new(),
            password: String::new(),
            remote_dir: "LumirVault".to_string(),
            auto_sync_minutes: 5,
            sync_on_startup: true,
            sync_on_edit: true,
            edit_debounce_seconds: 20,
            sync_on_focus: true,
            auto_merge: true,
            provider: "webdav".to_string(),
            s3_endpoint: String::new(),
            s3_region: "auto".to_string(),
            s3_bucket: String::new(),
            s3_access_key_id: String::new(),
            s3_secret_access_key: String::new(),
            s3_prefix: "LumirVault".to_string(),
            s3_force_path_style: true,
        }
    }
}

#[derive(Clone)]
enum RemoteBackend {
    WebDav {
        cfg: WebDavConfig,
        remote_segs: Vec<String>,
        remote_dir: String,
    },
    S3 {
        cfg: crate::s3::S3ClientConfig,
    },
}

impl RemoteBackend {
    fn from_config(cfg: &WebDavConfig) -> Result<Self, String> {
        if cfg.provider.eq_ignore_ascii_case("s3") {
            let s3_cfg = crate::s3::S3ClientConfig {
                endpoint: cfg.s3_endpoint.trim().to_string(),
                region: cfg.s3_region.trim().to_string(),
                bucket: cfg.s3_bucket.trim().to_string(),
                access_key_id: cfg.s3_access_key_id.trim().to_string(),
                secret_access_key: cfg.s3_secret_access_key.trim().to_string(),
                prefix: cfg.s3_prefix.trim().to_string(),
                force_path_style: cfg.s3_force_path_style,
            };
            crate::s3::validate_s3_config(&s3_cfg)?;
            Ok(Self::S3 { cfg: s3_cfg })
        } else {
            validate_remote_url(&cfg.url)?;
            let remote_segs = parse_remote_dir_segments(&cfg.remote_dir)?;
            let remote_dir = remote_segs.join("/");
            Ok(Self::WebDav {
                cfg: cfg.clone(),
                remote_segs,
                remote_dir,
            })
        }
    }

    fn label(&self) -> &'static str {
        match self {
            Self::WebDav { .. } => "WebDAV",
            Self::S3 { .. } => "S3 对象存储",
        }
    }

    async fn prepare(&self, client: &Client) -> Result<(), String> {
        match self {
            Self::WebDav {
                cfg, remote_segs, ..
            } => {
                let mut assets_segs: Vec<&str> = remote_segs.iter().map(|s| s.as_str()).collect();
                assets_segs.extend([".lumir", "assets"]);
                ensure_remote_collection(client, cfg, &assets_segs).await?;
                let mut annots_segs: Vec<&str> = remote_segs.iter().map(|s| s.as_str()).collect();
                annots_segs.extend([".lumir", "annotations"]);
                ensure_remote_collection(client, cfg, &annots_segs).await?;
                Ok(())
            }
            Self::S3 { .. } => Ok(()),
        }
    }

    async fn test_connection(&self, client: &Client) -> Result<String, String> {
        match self {
            Self::WebDav {
                cfg, remote_segs, ..
            } => {
                let propfind = Method::from_bytes(b"PROPFIND").map_err(|e| e.to_string())?;
                let base_url = join_webdav_url(&cfg.url, &[]);
                let resp = client
                    .request(propfind, &base_url)
                    .basic_auth(&cfg.username, Some(&cfg.password))
                    .header("Depth", "0")
                    .send()
                    .await
                    .map_err(|e| format!("无法连接 WebDAV 服务器：{}", e))?;

                let status = resp.status();
                if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
                    return Err("认证失败：请检查用户名或应用专用密码（如坚果云需使用应用密码）".to_string());
                }
                if !(status.is_success() || status.as_u16() == 207) {
                    return Err(format!("服务器返回异常状态：HTTP {}", status));
                }

                self.prepare(client).await?;
                Ok(format!("连接成功，已就绪远端目录 /{}", remote_segs.join("/")))
            }
            Self::S3 { cfg } => crate::s3::s3_test_connection(client, cfg).await,
        }
    }

    async fn get_bytes(
        &self,
        client: &Client,
        rel_segments: &[&str],
    ) -> Result<Option<Vec<u8>>, String> {
        match self {
            Self::WebDav {
                cfg, remote_dir, ..
            } => {
                let mut full_segs = Vec::with_capacity(rel_segments.len() + 1);
                full_segs.push(remote_dir.as_str());
                full_segs.extend_from_slice(rel_segments);
                let url = join_webdav_url(&cfg.url, &full_segs);
                webdav_get_bytes(client, cfg, &url).await
            }
            Self::S3 { cfg } => crate::s3::s3_get_bytes(client, cfg, rel_segments).await,
        }
    }

    async fn put_bytes(
        &self,
        client: &Client,
        rel_segments: &[&str],
        bytes: Vec<u8>,
        content_type: &str,
    ) -> Result<(), String> {
        match self {
            Self::WebDav {
                cfg, remote_dir, ..
            } => {
                let mut full_segs = Vec::with_capacity(rel_segments.len() + 1);
                full_segs.push(remote_dir.as_str());
                full_segs.extend_from_slice(rel_segments);
                let url = join_webdav_url(&cfg.url, &full_segs);
                webdav_put_bytes(client, cfg, &url, bytes, content_type).await
            }
            Self::S3 { cfg } => {
                crate::s3::s3_put_bytes(client, cfg, rel_segments, bytes, content_type).await
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SyncManifest {
    updated_at: u64,
    db_sha256: Option<String>,
    #[serde(default)]
    db_compressed: bool,
    assets: BTreeMap<String, String>,
    annotations: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct LocalSyncState {
    last_synced_at: u64,
    last_synced_db_sha256: Option<String>,
    #[serde(default)]
    annotation_hashes: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavSyncResult {
    /// "pushed" | "pulled" | "up_to_date" | "conflict" | "ink_conflict" | "needs_merge"
    pub status: String,
    pub message: String,
    pub pulled_db: bool,
    pub uploaded_files: usize,
    pub downloaded_files: usize,
    pub conflict_backup_path: Option<String>,
    pub conflict_backup_file: Option<String>,
    pub synced_at: u64,
}

fn webdav_config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法获取应用配置目录: {}", e))?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(WEBDAV_CONFIG_FILE))
}

fn load_webdav_config(app: &AppHandle) -> WebDavConfig {
    let Ok(path) = webdav_config_path(app) else {
        return WebDavConfig::default();
    };
    let Ok(raw) = fs::read_to_string(&path) else {
        return WebDavConfig::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn build_client() -> Result<Client, String> {
    Client::builder()
        .connect_timeout(Duration::from_secs(20))
        // 支持最高 120MB PDF 上传/下载，避免 45 秒硬超时中断同步
        .timeout(Duration::from_secs(300))
        .user_agent("LumirDesktop/1.0")
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {}", e))
}

pub(crate) fn validate_remote_url(raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请先填写服务器地址".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("服务器地址包含非法控制字符".to_string());
    }
    if let Some((_, rest)) = trimmed.split_once("://") {
        if rest.starts_with('/') || rest.starts_with('\\') {
            return Err("服务器地址缺少有效主机名".to_string());
        }
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| "服务器地址格式无效，请检查是否以 https:// 或 http:// 开头".to_string())?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return Err("服务器地址必须以 https:// 或 http:// 开头".to_string()),
    }
    let Some(raw_host) = parsed.host_str() else {
        return Err("服务器地址缺少有效主机名".to_string());
    };
    let host = raw_host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if host.is_empty() {
        return Err("服务器地址缺少有效主机名".to_string());
    }
    // 阻断云厂商元数据服务与 link-local 地址（SSRF 防护，包含 IPv4/IPv6 与映射地址）
    if host == "metadata.google.internal"
        || host == "metadata.goog"
        || host == "instance-data"
        || host == "169.254.169.254"
        || host == "169.254.170.2"
        || host == "fd00:ec2::254"
    {
        return Err("安全限制：禁止连接到云元数据地址".to_string());
    }
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        let blocked = match ip {
            std::net::IpAddr::V4(v4) => v4.is_link_local(),
            std::net::IpAddr::V6(v6) => {
                if let Some(mapped) = v6.to_ipv4_mapped() {
                    mapped.is_link_local()
                } else {
                    // AWS IPv6 IMDS fd00:ec2::254 or fe80::/10 link-local
                    let segs = v6.segments();
                    (segs[0] & 0xffc0) == 0xfe80
                        || (segs[0] == 0xfd00 && segs[1] == 0x0ec2 && segs[7] == 0x0254)
                }
            }
        };
        if blocked {
            return Err("安全限制：禁止连接到云元数据或链路本地地址".to_string());
        }
    }
    Ok(())
}

#[cfg(test)]
fn validate_webdav_url(raw: &str) -> Result<(), String> {
    validate_remote_url(raw)
}

pub(crate) fn parse_remote_dir_segments(raw: &str) -> Result<Vec<String>, String> {
    let effective = if raw.trim().is_empty() { "LumirVault" } else { raw.trim() };
    let mut segs = Vec::new();
    for seg in effective.split('/').filter(|s| !s.is_empty()) {
        if seg == "." || seg == ".." || seg.contains('\\') || seg.contains('\0') {
            return Err(format!("非法的远端目录路径: {}", raw));
        }
        segs.push(seg.to_string());
    }
    if segs.is_empty() {
        segs.push("LumirVault".to_string());
    }
    Ok(segs)
}

fn encode_url_segment(seg: &str) -> String {
    let mut out = String::with_capacity(seg.len());
    for byte in seg.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

fn join_webdav_url(base: &str, segments: &[&str]) -> String {
    let mut url = base.trim().trim_end_matches('/').to_string();
    for seg in segments {
        for piece in seg.trim().trim_matches('/').split('/').filter(|p| !p.is_empty()) {
            url.push('/');
            url.push_str(&encode_url_segment(piece));
        }
    }
    url
}

async fn ensure_remote_collection(
    client: &Client,
    cfg: &WebDavConfig,
    segments: &[&str],
) -> Result<(), String> {
    let mkcol = Method::from_bytes(b"MKCOL").map_err(|e| e.to_string())?;
    let mut current: Vec<&str> = Vec::new();
    for seg in segments {
        let cleaned = seg.trim().trim_matches('/');
        if cleaned.is_empty() {
            continue;
        }
        current.push(cleaned);
        let url = join_webdav_url(&cfg.url, &current);
        let mut last_err = String::new();
        let mut ok = false;
        for attempt in 0..MAX_RETRY_ATTEMPTS {
            match client
                .request(mkcol.clone(), &url)
                .basic_auth(&cfg.username, Some(&cfg.password))
                .send()
                .await
            {
                Ok(resp) => {
                    let status = resp.status();
                    // 201 Created, 405 Method Not Allowed (already exists), 301/302/409 (exists on some servers)
                    if status.is_success()
                        || status == StatusCode::METHOD_NOT_ALLOWED
                        || status == StatusCode::MOVED_PERMANENTLY
                        || status == StatusCode::FOUND
                        || status == StatusCode::CONFLICT
                    {
                        ok = true;
                        break;
                    }
                    last_err = format!("远端目录创建失败 ({}): HTTP {}", url, status);
                    if !is_retryable_status(status) || attempt + 1 >= MAX_RETRY_ATTEMPTS {
                        return Err(last_err);
                    }
                    let ra = resp.headers().get("retry-after").and_then(|v| v.to_str().ok());
                    tokio::time::sleep(retry_backoff_duration(attempt, ra)).await;
                }
                Err(e) => {
                    last_err = format!("创建远端目录失败 ({}): {}", url, e);
                    if attempt + 1 >= MAX_RETRY_ATTEMPTS {
                        return Err(last_err);
                    }
                    tokio::time::sleep(retry_backoff_duration(attempt, None)).await;
                }
            }
        }
        if !ok {
            return Err(last_err);
        }
    }
    Ok(())
}

async fn webdav_get_bytes(
    client: &Client,
    cfg: &WebDavConfig,
    url: &str,
) -> Result<Option<Vec<u8>>, String> {
    let mut last_err = String::new();
    for attempt in 0..MAX_RETRY_ATTEMPTS {
        match client
            .get(url)
            .basic_auth(&cfg.username, Some(&cfg.password))
            .send()
            .await
        {
            Ok(resp) => {
                let status = resp.status();
                if status == StatusCode::NOT_FOUND {
                    return Ok(None);
                }
                if status.is_success() {
                    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
                    return Ok(Some(bytes.to_vec()));
                }
                last_err = format!("拉取远端文件失败 ({}): HTTP {}", url, status);
                if !is_retryable_status(status) || attempt + 1 >= MAX_RETRY_ATTEMPTS {
                    return Err(last_err);
                }
                let ra = resp.headers().get("retry-after").and_then(|v| v.to_str().ok());
                tokio::time::sleep(retry_backoff_duration(attempt, ra)).await;
            }
            Err(e) => {
                last_err = format!("拉取远端文件失败 ({}): {}", url, e);
                if attempt + 1 >= MAX_RETRY_ATTEMPTS {
                    return Err(last_err);
                }
                tokio::time::sleep(retry_backoff_duration(attempt, None)).await;
            }
        }
    }
    Err(last_err)
}

async fn webdav_put_bytes(
    client: &Client,
    cfg: &WebDavConfig,
    url: &str,
    bytes: Vec<u8>,
    content_type: &str,
) -> Result<(), String> {
    let mut last_err = String::new();
    for attempt in 0..MAX_RETRY_ATTEMPTS {
        match client
            .put(url)
            .basic_auth(&cfg.username, Some(&cfg.password))
            .header("Content-Type", content_type)
            .body(bytes.clone())
            .send()
            .await
        {
            Ok(resp) => {
                let status = resp.status();
                if status.is_success() {
                    return Ok(());
                }
                last_err = format!("上传文件失败 ({}): HTTP {}", url, status);
                if !is_retryable_status(status) || attempt + 1 >= MAX_RETRY_ATTEMPTS {
                    return Err(last_err);
                }
                let ra = resp.headers().get("retry-after").and_then(|v| v.to_str().ok());
                tokio::time::sleep(retry_backoff_duration(attempt, ra)).await;
            }
            Err(e) => {
                last_err = format!("上传文件失败 ({}): {}", url, e);
                if attempt + 1 >= MAX_RETRY_ATTEMPTS {
                    return Err(last_err);
                }
                tokio::time::sleep(retry_backoff_duration(attempt, None)).await;
            }
        }
    }
    Err(last_err)
}

async fn fetch_remote_db(
    client: &Client,
    backend: &RemoteBackend,
    manifest: Option<&SyncManifest>,
) -> Result<Option<Vec<u8>>, String> {
    let prefer_gz = manifest.map(|m| m.db_compressed).unwrap_or(false);
    if prefer_gz {
        if let Some(gz_bytes) = backend.get_bytes(client, &[".lumir", "db.json.gz"]).await? {
            return Ok(Some(gzip_decompress(&gz_bytes)?));
        }
    }
    backend.get_bytes(client, &[".lumir", "db.json"]).await
}

async fn push_remote_db(
    client: &Client,
    backend: &RemoteBackend,
    bytes: &[u8],
) -> Result<bool, String> {
    if bytes.len() >= GZIP_DB_THRESHOLD_BYTES {
        let compressed = gzip_compress(bytes)?;
        backend
            .put_bytes(client, &[".lumir", "db.json.gz"], compressed, "application/gzip")
            .await?;
        Ok(true)
    } else {
        backend
            .put_bytes(client, &[".lumir", "db.json"], bytes.to_vec(), "application/json")
            .await?;
        Ok(false)
    }
}

/// Validate that a filename from a remote sync manifest is a safe single-segment
/// ASCII filename (no path traversal, no separators, no hidden dot-prefix).
fn is_safe_flat_filename(name: &str) -> bool {
    if name.is_empty() || name.len() > 160 || name.starts_with('.') {
        return false;
    }
    if name.contains('/') || name.contains('\\') || name.contains('\0') {
        return false;
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
    {
        return false;
    }
    let mut comps = Path::new(name).components();
    matches!((comps.next(), comps.next()), (Some(Component::Normal(_)), None))
}

#[derive(Debug, PartialEq, Eq)]
struct FileSyncPlan {
    to_upload: Vec<String>,
    to_download: Vec<String>,
}

/// Compute upload/download lists for sidecar files (assets / annotations).
/// - Files existing only locally are uploaded.
/// - Safe files existing only remotely are downloaded.
/// - Files existing on both sides with different hashes follow `prefer_remote`
///   (`true` when the remote db.json was pulled so stale local edits do not
///   overwrite newer remote annotations/assets).
fn plan_file_sync(
    local: &BTreeMap<String, String>,
    remote: &BTreeMap<String, String>,
    prefer_remote: bool,
) -> FileSyncPlan {
    let mut to_upload = Vec::new();
    let mut to_download = Vec::new();

    for (name, local_hash) in local {
        if !is_safe_flat_filename(name) {
            continue;
        }
        match remote.get(name) {
            None => to_upload.push(name.clone()),
            Some(remote_hash) if remote_hash != local_hash => {
                if prefer_remote {
                    to_download.push(name.clone());
                } else {
                    to_upload.push(name.clone());
                }
            }
            Some(_) => {}
        }
    }

    for name in remote.keys() {
        if !is_safe_flat_filename(name) {
            continue;
        }
        if !local.contains_key(name) {
            to_download.push(name.clone());
        }
    }

    FileSyncPlan {
        to_upload,
        to_download,
    }
}

fn parse_sync_manifest(bytes: &[u8]) -> Result<SyncManifest, String> {
    let invalid = "远端同步清单损坏，已停止写入。请先恢复 sync-manifest.json";
    let manifest: SyncManifest = serde_json::from_slice(bytes).map_err(|_| invalid.to_string())?;
    let valid_hash = |hash: &String| hash.len() == 64 && hash.bytes().all(|c| c.is_ascii_hexdigit());
    if !manifest.db_sha256.as_ref().is_some_and(valid_hash)
        || !manifest.assets.values().all(valid_hash)
        || !manifest.annotations.values().all(valid_hash)
    {
        return Err(invalid.to_string());
    }
    Ok(manifest)
}

fn validate_remote_snapshot(bytes: &[u8]) -> Result<(), String> {
    let invalid = "云端知识库格式损坏或版本不受支持，已中止同步";
    let db: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| invalid.to_string())?;
    let version = match db.get("schemaVersion") {
        Some(v) => v.as_u64().filter(|v| (1..=5).contains(v)).ok_or(invalid)?,
        None => 0,
    };
    let modern = version >= 4 || ["libraries", "views", "viewItems"].iter().any(|key| db.get(key).is_some());
    let required: &[&str] = if modern { &["cards", "libraries", "views", "viewItems"] } else { &["cards", "maps"] };
    for key in required.iter().chain(["bindings", "hubs", "refs"].iter()) {
        if db.get(key).is_none() && !required.contains(key) {
            continue;
        }
        if !db[key].as_array().is_some_and(|rows| rows.iter().all(|row| row.is_object())) {
            return Err(invalid.to_string());
        }
    }
    Ok(())
}

// 主库和手写墨迹的修改方向相互独立。缺少共同基准时不猜测哪个版本更新。
fn plan_annotations(
    local: &BTreeMap<String, String>,
    remote: &BTreeMap<String, String>,
    base: &BTreeMap<String, String>,
    mode: Option<&str>,
) -> Result<FileSyncPlan, String> {
    let mut plan = FileSyncPlan { to_upload: Vec::new(), to_download: Vec::new() };
    for (name, hash) in local {
        if !is_safe_flat_filename(name) {
            continue;
        }
        match remote.get(name) {
            None => plan.to_upload.push(name.clone()),
            Some(r) if hash == r => {}
            Some(_) if base.get(name) == Some(hash) => plan.to_download.push(name.clone()),
            Some(r) if base.get(name) == Some(r) => plan.to_upload.push(name.clone()),
            Some(_) if matches!(mode, Some("ink_remote" | "force_pull")) => plan.to_download.push(name.clone()),
            Some(_) if matches!(mode, Some("ink_local" | "force_push")) => plan.to_upload.push(name.clone()),
            _ => return Err(format!("墨迹 {} 存在不同版本，已停止覆盖。请备份两端并选择保留版本", name)),
        }
    }
    for name in remote.keys() {
        if is_safe_flat_filename(name) && !local.contains_key(name) {
            plan.to_download.push(name.clone());
        }
    }
    Ok(plan)
}

fn scan_dir_hashes(dir: &Path) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return map;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                // 对 PDF/图片 .bin 大文件优先复用同目录 .meta.json 中已缓存的 sha256，避免每 5 分钟全量重读数百 MB 磁盘
                if let Some(stem) = name.strip_suffix(".bin") {
                    let meta_path = dir.join(format!("{}.meta.json", stem));
                    if let Ok(meta_raw) = fs::read_to_string(&meta_path) {
                        if let Ok(meta) = serde_json::from_str::<AssetMeta>(&meta_raw) {
                            if let Ok(fs_meta) = fs::metadata(&path) {
                                if fs_meta.len() as usize == meta.size && !meta.sha256.is_empty() {
                                    map.insert(name.to_string(), meta.sha256);
                                    continue;
                                }
                            }
                        }
                    }
                }
                if let Ok(bytes) = fs::read(&path) {
                    map.insert(name.to_string(), sha256_hex(&bytes));
                }
            }
        }
    }
    map
}

fn load_local_sync_state(meta_dir: &Path) -> LocalSyncState {
    let path = meta_dir.join("sync-state.json");
    let Ok(raw) = fs::read_to_string(&path) else {
        return LocalSyncState::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_local_sync_state(meta_dir: &Path, state: &LocalSyncState) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(state).map_err(|e| e.to_string())?;
    atomic_write(&meta_dir.join("sync-state.json"), &bytes)
}

#[tauri::command]
pub fn webdav_get_config(app: AppHandle) -> WebDavConfig {
    load_webdav_config(&app)
}

#[tauri::command]
pub fn webdav_set_config(app: AppHandle, config: WebDavConfig) -> Result<WebDavConfig, String> {
    let path = webdav_config_path(&app)?;
    let bytes = serde_json::to_vec_pretty(&config).map_err(|e| e.to_string())?;
    atomic_write(&path, &bytes)?;
    Ok(config)
}

#[tauri::command]
pub async fn webdav_test_connection(config: WebDavConfig) -> Result<String, String> {
    let backend = RemoteBackend::from_config(&config)?;
    let client = build_client()?;
    backend.test_connection(&client).await
}

#[tauri::command]
pub async fn webdav_sync_now(
    app: AppHandle,
    resolution: Option<String>,
    ink_resolution: Option<String>,
) -> Result<WebDavSyncResult, String> {
    let _sync_guard = SyncLockGuard::try_acquire()?;
    let cfg = load_webdav_config(&app);
    if !cfg.enabled {
        return Err("远程同步尚未启用".to_string());
    }
    let backend = RemoteBackend::from_config(&cfg)?;
    let provider_label = backend.label();

    let root = require_vault_root(&app)?;
    let meta_dir = root.join(".lumir");
    let db_path = meta_dir.join("db.json");

    let client = build_client()?;
    backend.prepare(&client).await?;

    let remote_manifest: Option<SyncManifest> = match backend
        .get_bytes(&client, &[".lumir", "sync-manifest.json"])
        .await?
    {
        Some(bytes) => Some(parse_sync_manifest(&bytes)?),
        None => {
            for name in ["db.json", "db.json.gz"] {
                if backend.get_bytes(&client, &[".lumir", name]).await?.is_some() {
                    return Err("远端已有知识库但缺少同步清单，已停止写入。请先恢复 sync-manifest.json".into());
                }
            }
            None
        }
    };

    let (local_db_bytes, local_state, local_assets, local_annots) = {
        let db_p = db_path.clone();
        let meta_d = meta_dir.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let db_bytes = fs::read(&db_p).ok();
            let state = load_local_sync_state(&meta_d);
            let assets = scan_dir_hashes(&meta_d.join("assets"));
            let annots = scan_dir_hashes(&meta_d.join("annotations"));
            (db_bytes, state, assets, annots)
        })
        .await
        .map_err(|e| format!("扫描本地同步状态异常: {}", e))?
    };

    let remote_annots = remote_manifest.as_ref().map(|m| m.annotations.clone()).unwrap_or_default();
    let annot_plan = match plan_annotations(
        &local_annots, &remote_annots, &local_state.annotation_hashes,
        ink_resolution.as_deref().or(resolution.as_deref()),
    ) {
        Ok(plan) => plan,
        Err(message) => return Ok(WebDavSyncResult {
            status: "ink_conflict".into(),
            message,
            pulled_db: false,
            uploaded_files: 0,
            downloaded_files: 0,
            conflict_backup_path: None,
            conflict_backup_file: None,
            synced_at: local_state.last_synced_at,
        }),
    };
    let local_db_sha = local_db_bytes.as_deref().map(sha256_hex);
    let remote_db_sha = remote_manifest.as_ref().and_then(|m| m.db_sha256.clone());
    let mut remote_compressed_flag = remote_manifest.as_ref().map(|m| m.db_compressed).unwrap_or(false);

    let local_changed = local_db_sha != local_state.last_synced_db_sha256;
    let remote_changed = remote_db_sha.is_some() && remote_db_sha != local_state.last_synced_db_sha256;
    let force_mode = match resolution.as_deref() {
        None | Some("") => None,
        Some("force_pull") => Some("force_pull"),
        Some("force_push") => Some("force_push"),
        Some("merge_push") => Some("merge_push"),
        Some(other) => return Err(format!("不支持的同步冲突处理策略: {}", other)),
    };

    let mut uploaded_files = 0usize;
    let mut downloaded_files = 0usize;
    let mut pulled_db = false;
    let mut synced_bytes = local_db_bytes;
    let mut push_db = false;
    let mut status = "up_to_date".to_string();
    let mut message = "本地与云端已保持一致".to_string();
    let mut conflict_backup_path: Option<String> = None;
    let conflict_backup_file: Option<String> = None;

    // 1. 决定主库 db.json 的同步方向（拉取时先校验 SHA-256 与合法 JSON，并留存 pre-pull 本地备份；推送先暂存等附件传完再落云端）
    // 自动合并只确定主库的推送方向，不能当成用户强制覆盖批注的指令。
    let push_requested = matches!(force_mode, Some("force_push" | "merge_push"));
    let should_pull = force_mode == Some("force_pull")
        || (!push_requested
            && local_db_sha != remote_db_sha
            && remote_db_sha.is_some()
            && (!local_changed || local_db_sha.is_none()));
    let should_push = push_requested
        || (local_db_sha != remote_db_sha && local_db_sha.is_some() && !remote_changed);

    if local_db_sha == remote_db_sha && force_mode.is_none() {
        // Equal
    } else if should_pull {
        if let Some(bytes) = fetch_remote_db(&client, &backend, remote_manifest.as_ref()).await? {
            if let Some(ref expected_sha) = remote_db_sha {
                let actual_sha = sha256_hex(&bytes);
                if &actual_sha != expected_sha {
                    return Err("云端 db.json 完整性校验失败（SHA-256 不一致），已中止拉取以保护本地数据".to_string());
                }
            }
            validate_remote_snapshot(&bytes)?;
            synced_bytes = Some(bytes);
            pulled_db = true;
            downloaded_files += 1;
            status = "pulled".to_string();
            message = if force_mode == Some("force_pull") {
                "已采用云端版本覆盖本地（原本地快照已保存在 .lumir/backups/）".to_string()
            } else {
                format!("已从 {} 拉取最新知识库", provider_label)
            };
        } else {
            return Err("云端尚未找到 db.json，无法采用云端版本覆盖本地".to_string());
        }
    } else if should_push {
        if synced_bytes.is_some() {
            push_db = true;
            status = "pushed".to_string();
            message = if force_mode == Some("force_push") {
                "已强制以本机版本覆盖云端".to_string()
            } else {
                format!("已将本地更改推送到 {}", provider_label)
            };
        }
    } else {
        // 双方同时修改 -> 拉取远端快照存入 .lumir/backups/；若启用自动合并则交回前端三方合并
        let ts = now_millis();
        let backup_name = format!("db.conflict.{}.json", ts);
        let mut saved_backup_file: Option<String> = None;
        if let Some(remote_bytes) = fetch_remote_db(&client, &backend, remote_manifest.as_ref()).await? {
            if let Some(ref expected_sha) = remote_db_sha {
                let actual_sha = sha256_hex(&remote_bytes);
                if &actual_sha != expected_sha {
                    return Err("云端冲突副本完整性校验失败（SHA-256 不一致），已中止同步".to_string());
                }
            }
            validate_remote_snapshot(&remote_bytes)?;
            let backup_file = meta_dir.join("backups").join(&backup_name);
            atomic_write(&backup_file, &remote_bytes)?;
            conflict_backup_path = Some(backup_file.to_string_lossy().to_string());
            saved_backup_file = Some(backup_name);
        }
        if cfg.auto_merge && saved_backup_file.is_some() {
            return Ok(WebDavSyncResult {
                status: "needs_merge".to_string(),
                message: "检测到多端同时修改，正在自动执行实体级三方合并…".to_string(),
                pulled_db: false,
                uploaded_files: 0,
                downloaded_files: 0,
                conflict_backup_path,
                conflict_backup_file: saved_backup_file,
                synced_at: ts,
            });
        }
        return Ok(WebDavSyncResult {
            status: "conflict".to_string(),
            message: "检测到多端同时修改冲突：已保留本机版本，远端快照已另存至 .lumir/backups/，可在下方选择「保留本机强推」或「采用云端版本」".to_string(),
            pulled_db: false,
            uploaded_files: 0,
            downloaded_files: 0,
            conflict_backup_path,
            conflict_backup_file: saved_backup_file,
            synced_at: ts,
        });
    }

    // 2. 先并发增量同步附件与手写墨迹（限制最大并发 4，确保 sidecar 就绪后再提交 db.json 与 manifest）
    let remote_assets: BTreeMap<String, String> = remote_manifest
        .as_ref()
        .map(|m| {
            m.assets
                .iter()
                .filter(|(k, _)| is_safe_flat_filename(k))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect()
        })
        .unwrap_or_default();
    let semaphore = Arc::new(Semaphore::new(SIDECAR_CONCURRENCY));
    let mut merged_assets = remote_assets.clone();
    let mut merged_annots = remote_annots.clone();
    merged_annots.retain(|k, _| is_safe_flat_filename(k));

    let asset_plan = plan_file_sync(&local_assets, &remote_assets, pulled_db);


    enum SidecarOutcome {
        Uploaded { is_asset: bool, name: String, hash: String },
        Downloaded { is_asset: bool, name: String, hash: String },
        Skipped,
    }

    let mut join_set: JoinSet<Result<SidecarOutcome, String>> = JoinSet::new();

    for name in asset_plan.to_upload {
        if let Some(hash) = local_assets.get(&name).cloned() {
            let sem = semaphore.clone();
            let client = client.clone();
            let backend = backend.clone();
            let path = meta_dir.join("assets").join(&name);
            join_set.spawn(async move {
                let _permit = sem.acquire_owned().await.map_err(|e| e.to_string())?;
                let bytes = match fs::read(&path) {
                    Ok(b) => b,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                        return Ok(SidecarOutcome::Skipped);
                    }
                    Err(e) => return Err(e.to_string()),
                };
                backend
                    .put_bytes(
                        &client,
                        &[".lumir", "assets", &name],
                        bytes,
                        "application/octet-stream",
                    )
                    .await?;
                Ok(SidecarOutcome::Uploaded { is_asset: true, name, hash })
            });
        }
    }
    for name in asset_plan.to_download {
        if let Some(hash) = remote_assets.get(&name).cloned() {
            let sem = semaphore.clone();
            let client = client.clone();
            let backend = backend.clone();
            let path = meta_dir.join("assets").join(&name);
            join_set.spawn(async move {
                let _permit = sem.acquire_owned().await.map_err(|e| e.to_string())?;
                if let Some(bytes) = backend
                    .get_bytes(&client, &[".lumir", "assets", &name])
                    .await?
                {
                    if sha256_hex(&bytes) != hash {
                        return Err(format!("远端附件 {} 校验失败，已中止同步", name));
                    }
                    atomic_write(&path, &bytes)?;
                    return Ok(SidecarOutcome::Downloaded { is_asset: true, name, hash });
                }
                Ok(SidecarOutcome::Skipped)
            });
        }
    }
    for name in annot_plan.to_upload {
        if let Some(hash) = local_annots.get(&name).cloned() {
            let sem = semaphore.clone();
            let client = client.clone();
            let backend = backend.clone();
            let path = meta_dir.join("annotations").join(&name);
            join_set.spawn(async move {
                let _permit = sem.acquire_owned().await.map_err(|e| e.to_string())?;
                let bytes = match fs::read(&path) {
                    Ok(b) => b,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                        return Ok(SidecarOutcome::Skipped);
                    }
                    Err(e) => return Err(e.to_string()),
                };
                if sha256_hex(&bytes) != hash {
                    return Err(format!("本地墨迹 {} 已更新，请重新同步", name));
                }
                backend
                    .put_bytes(
                        &client,
                        &[".lumir", "annotations", &name],
                        bytes,
                        "application/json",
                    )
                    .await?;
                Ok(SidecarOutcome::Uploaded { is_asset: false, name, hash })
            });
        }
    }
    for name in annot_plan.to_download {
        if let Some(hash) = remote_annots.get(&name).cloned() {
            let sem = semaphore.clone();
            let client = client.clone();
            let backend = backend.clone();
            let path = meta_dir.join("annotations").join(&name);
            let previous = local_annots.get(&name).cloned();
            join_set.spawn(async move {
                let _permit = sem.acquire_owned().await.map_err(|e| e.to_string())?;
                if let Some(bytes) = backend
                    .get_bytes(&client, &[".lumir", "annotations", &name])
                    .await?
                {
                    if sha256_hex(&bytes) != hash {
                        return Err(format!("远端墨迹 {} 校验失败，已中止同步", name));
                    }
                    serde_json::from_slice::<Vec<serde_json::Value>>(&bytes)
                        .map_err(|_| format!("远端墨迹 {} 格式错误", name))?;
                    let _guard = lock_vault_io();
                    if fs::read(&path).ok().as_deref().map(sha256_hex) != previous {
                        return Err(format!("下载期间本地墨迹 {} 已修改，请重新同步", name));
                    }
                    atomic_write(&path, &bytes)?;
                    return Ok(SidecarOutcome::Downloaded { is_asset: false, name, hash });
                }
                Err(format!("远端缺少墨迹 {}，已停止同步", name))
            });
        }
    }

    while let Some(res) = join_set.join_next().await {
        match res.map_err(|e| format!("并发同步任务异常: {}", e))?? {
            SidecarOutcome::Uploaded { is_asset, name, hash } => {
                if is_asset {
                    merged_assets.insert(name, hash);
                } else {
                    merged_annots.insert(name, hash);
                }
                uploaded_files += 1;
            }
            SidecarOutcome::Downloaded { is_asset, name, hash } => {
                if is_asset {
                    merged_assets.insert(name, hash);
                } else {
                    merged_annots.insert(name, hash);
                }
                downloaded_files += 1;
            }
            SidecarOutcome::Skipped => {}
        }
    }

    // 3. 附件同步完成后再上传主库（>=4KB 自动 gzip 压缩为 db.json.gz），最后更新 sync-manifest.json（原子发布顺序）
    let final_db_bytes = synced_bytes.ok_or("没有可同步的知识库")?;
    if push_db {
        remote_compressed_flag = push_remote_db(&client, &backend, &final_db_bytes).await?;
        uploaded_files += 1;
    }
    // 哈希与基准必须来自实际传输的快照，网络请求期间本机可能又写入了新卡片。
    let final_db_sha = Some(sha256_hex(&final_db_bytes));
    let synced_at = now_millis();

    if uploaded_files > 0 || remote_manifest.is_none() {
        let next_manifest = SyncManifest {
            updated_at: synced_at,
            db_sha256: final_db_sha.clone(),
            db_compressed: remote_compressed_flag,
            assets: merged_assets,
            annotations: merged_annots.clone(),
        };
        let manifest_bytes = serde_json::to_vec_pretty(&next_manifest).map_err(|e| e.to_string())?;
        backend
            .put_bytes(
                &client,
                &[".lumir", "sync-manifest.json"],
                manifest_bytes,
                "application/json",
            )
            .await?;
        if status == "up_to_date" {
            status = "pushed".to_string();
            message = format!("已同步 {} 个附件/墨迹文件至云端", uploaded_files);
        }
    } else if downloaded_files > 0 && status == "up_to_date" {
        status = "pulled".to_string();
        message = format!("已从云端拉取 {} 个附件/墨迹文件", downloaded_files);
    }

    if pulled_db {
        let _guard = lock_vault_io();
        let current = match fs::read(&db_path) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.to_string()),
        };
        if current.as_deref().map(sha256_hex) != local_db_sha {
            return Err("下载期间本地库已更新，已保留修改，请重新同步".into());
        }
        if let Some(old) = current {
            let backup = meta_dir.join("backups").join(format!("db.pre-pull.{}.json", synced_at));
            atomic_write(&backup, &old)?;
        }
        atomic_write(&db_path, &final_db_bytes)?;
        record_app_db_snapshot(&db_path, &final_db_bytes);
    }
    write_sync_base_for_root(&app, &root, &final_db_bytes)?;

    save_local_sync_state(
        &meta_dir,
        &LocalSyncState {
            last_synced_at: synced_at,
            last_synced_db_sha256: final_db_sha,
            annotation_hashes: merged_annots,
        },
    )?;

    Ok(WebDavSyncResult {
        status,
        message,
        pulled_db,
        uploaded_files,
        downloaded_files,
        conflict_backup_path,
        conflict_backup_file,
        synced_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn damaged_manifests_and_unknown_snapshots_are_rejected() {
        assert!(parse_sync_manifest(br#"{"updatedAt":"#).is_err());
        assert!(parse_sync_manifest(br#"{"updatedAt":0,"assets":{},"annotations":{}}"#).is_err());
        let good = SyncManifest { db_sha256: Some(sha256_hex(b"db")), ..Default::default() };
        assert!(parse_sync_manifest(&serde_json::to_vec(&good).unwrap()).is_ok());
        assert!(validate_remote_snapshot(br#"{"unrelated":true}"#).is_err());
        assert!(validate_remote_snapshot(br#"{"schemaVersion":5,"cards":[]}"#).is_err());
        assert!(validate_remote_snapshot(br#"{"maps":[],"cards":[]}"#).is_ok());
        assert!(validate_remote_snapshot(br#"{"libraries":[],"views":[],"viewItems":[],"cards":[]}"#).is_ok());
    }

    #[test]
    fn annotation_direction_is_independent_of_database_direction() {
        let page = "v__0.json";
        let snapshot = |hash: &str| BTreeMap::from([(page.to_string(), hash.to_string())]);
        let base = snapshot("one");
        let edited = snapshot("two");
        let erased = snapshot(&sha256_hex(b"[]"));
        assert_eq!(plan_annotations(&base, &edited, &base, None).unwrap().to_download, [page]);
        assert_eq!(plan_annotations(&erased, &base, &base, None).unwrap().to_upload, [page]);
        assert!(plan_annotations(&erased, &edited, &base, Some("merge_push")).is_err());
        assert_eq!(plan_annotations(&erased, &edited, &base, Some("ink_remote")).unwrap().to_download, [page]);
        assert_eq!(plan_annotations(&erased, &edited, &base, Some("ink_local")).unwrap().to_upload, [page]);
    }

    #[test]
    fn validate_webdav_url_blocks_bad_schemes_and_metadata_ssrf() {
        assert!(validate_webdav_url("https://dav.jianguoyun.com/dav/").is_ok());
        assert!(validate_webdav_url("http://127.0.0.1:5244/dav/").is_ok());
        assert!(validate_webdav_url("http://[::1]:5244/dav/").is_ok());
        assert!(validate_webdav_url("file:///etc/passwd").is_err());
        assert!(validate_webdav_url("http://169.254.169.254/latest/meta-data/").is_err());
        assert!(validate_webdav_url("http://169.254.169.254?foo=bar").is_err());
        assert!(validate_webdav_url("http://169.254.169.254#frag").is_err());
        assert!(validate_webdav_url("http://2852039166/latest/meta-data/").is_err());
        assert!(validate_webdav_url("http://0251.0376.0251.0376/").is_err());
        assert!(validate_webdav_url("http://[::ffff:169.254.169.254]/").is_err());
        assert!(validate_webdav_url("http://[fd00:ec2::254]/").is_err());
        assert!(validate_webdav_url("http://[fe80::1]/").is_err());
        assert!(validate_webdav_url("http://metadata.google.internal/").is_err());
        assert!(validate_webdav_url("http://metadata.google.internal./").is_err());
        assert!(validate_webdav_url("https://dav.example.com/\r\nX-Injected: 1").is_err());
        assert!(validate_webdav_url("http:///no-host").is_err());
    }

    #[test]
    fn parse_remote_dir_segments_splits_nested_and_rejects_traversal() {
        assert_eq!(parse_remote_dir_segments("notes/LumirVault").unwrap(), vec!["notes", "LumirVault"]);
        assert_eq!(parse_remote_dir_segments("").unwrap(), vec!["LumirVault"]);
        assert!(parse_remote_dir_segments("../escape").is_err());
    }

    #[test]
    fn safe_flat_filename_rejects_path_traversal_and_hidden_files() {
        assert!(is_safe_flat_filename("ast_123.bin"));
        assert!(is_safe_flat_filename("view_1__4.json"));
        assert!(is_safe_flat_filename("a-b_c.meta.json"));

        assert!(!is_safe_flat_filename(""));
        assert!(!is_safe_flat_filename("."));
        assert!(!is_safe_flat_filename(".."));
        assert!(!is_safe_flat_filename("../db.json"));
        assert!(!is_safe_flat_filename("..\\db.json"));
        assert!(!is_safe_flat_filename("sub/file.json"));
        assert!(!is_safe_flat_filename(".env"));
        assert!(!is_safe_flat_filename("C:evil.json"));
    }

    #[test]
    fn plan_file_sync_respects_pull_vs_push_direction_and_filters_unsafe_names() {
        let mut local = BTreeMap::new();
        local.insert("only_local.json".to_string(), "h1".to_string());
        local.insert("same.json".to_string(), "h2".to_string());
        local.insert("changed.json".to_string(), "h_local".to_string());

        let mut remote = BTreeMap::new();
        remote.insert("only_remote.json".to_string(), "h3".to_string());
        remote.insert("same.json".to_string(), "h2".to_string());
        remote.insert("changed.json".to_string(), "h_remote".to_string());
        remote.insert("../escape.json".to_string(), "evil".to_string());

        // Push direction (prefer_remote = false): changed.json uploads local
        let push_plan = plan_file_sync(&local, &remote, false);
        assert_eq!(push_plan.to_upload, vec!["changed.json", "only_local.json"]);
        assert_eq!(push_plan.to_download, vec!["only_remote.json"]);

        // Pull direction (prefer_remote = true): changed.json downloads remote instead of overwriting it
        let pull_plan = plan_file_sync(&local, &remote, true);
        assert_eq!(pull_plan.to_upload, vec!["only_local.json"]);
        assert_eq!(pull_plan.to_download, vec!["changed.json", "only_remote.json"]);
    }

    #[test]
    fn join_webdav_url_normalizes_slashes() {
        assert_eq!(
            join_webdav_url("https://dav.example.com/dav/", &["/LumirVault/", ".lumir", "db.json"]),
            "https://dav.example.com/dav/LumirVault/.lumir/db.json"
        );
    }

    #[test]
    fn gzip_roundtrip_preserves_bytes_and_sha256() {
        let sample = r#"{"schemaVersion":5,"cards":[{"id":"c1","text":"hello world hello world"}]}"#.repeat(200);
        let compressed = gzip_compress(sample.as_bytes()).expect("gzip compress");
        assert!(compressed.len() < sample.len(), "gzip should shrink repetitive JSON");
        let decompressed = gzip_decompress(&compressed).expect("gzip decompress");
        assert_eq!(sha256_hex(&decompressed), sha256_hex(sample.as_bytes()));
    }

    #[test]
    fn legacy_webdav_config_deserializes_with_smart_defaults() {
        let legacy = r#"{
            "enabled": true,
            "url": "https://dav.jianguoyun.com/dav/",
            "username": "u@example.com",
            "password": "pw",
            "remoteDir": "LumirVault",
            "autoSyncMinutes": 5
        }"#;
        let cfg: WebDavConfig = serde_json::from_str(legacy).expect("deserialize legacy config");
        assert!(cfg.sync_on_startup);
        assert!(cfg.sync_on_edit);
        assert_eq!(cfg.edit_debounce_seconds, 20);
        assert!(cfg.sync_on_focus);
        assert!(cfg.auto_merge);
        assert_eq!(cfg.provider, "webdav");
        assert_eq!(cfg.s3_region, "auto");
        assert_eq!(cfg.s3_prefix, "LumirVault");
        assert!(cfg.s3_force_path_style);
    }

    #[test]
    fn s3_config_serializes_and_deserializes_cleanly() {
        let cfg = WebDavConfig {
            enabled: true,
            provider: "s3".to_string(),
            s3_endpoint: "https://acct.r2.cloudflarestorage.com".to_string(),
            s3_region: "auto".to_string(),
            s3_bucket: "lumir-notes".to_string(),
            s3_access_key_id: "ak123".to_string(),
            s3_secret_access_key: "sk456".to_string(),
            s3_prefix: "LumirVault".to_string(),
            s3_force_path_style: true,
            ..WebDavConfig::default()
        };
        let json = serde_json::to_string(&cfg).expect("serialize");
        let parsed: WebDavConfig = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(parsed.provider, "s3");
        assert_eq!(parsed.s3_bucket, "lumir-notes");
        assert!(parsed.s3_force_path_style);
        assert!(RemoteBackend::from_config(&parsed).is_ok());
    }

    #[test]
    fn retryable_status_classification() {
        assert!(is_retryable_status(StatusCode::TOO_MANY_REQUESTS));
        assert!(is_retryable_status(StatusCode::BAD_GATEWAY));
        assert!(is_retryable_status(StatusCode::SERVICE_UNAVAILABLE));
        assert!(is_retryable_status(StatusCode::GATEWAY_TIMEOUT));
        assert!(is_retryable_status(StatusCode::REQUEST_TIMEOUT));
        assert!(is_retryable_status(StatusCode::INTERNAL_SERVER_ERROR));

        assert!(!is_retryable_status(StatusCode::UNAUTHORIZED));
        assert!(!is_retryable_status(StatusCode::FORBIDDEN));
        assert!(!is_retryable_status(StatusCode::NOT_FOUND));
        assert!(!is_retryable_status(StatusCode::BAD_REQUEST));
    }
}
