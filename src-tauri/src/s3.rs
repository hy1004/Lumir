//! 纯 Rust S3 兼容对象存储客户端（零新增依赖）。
//!
//! 基于 AWS Signature Version 4（HMAC-SHA256）签名，原生兼容：
//! - Cloudflare R2（Path-Style，region: `auto`）
//! - 阿里云 OSS / 腾讯云 COS（Virtual-Hosted Style）
//! - Backblaze B2 / AWS S3
//! - 自建 MinIO / RustFS / Garage（Path-Style）

use crate::vault::sha256_hex;
use crate::webdav::{
    is_retryable_status, parse_remote_dir_segments, retry_backoff_duration, validate_remote_url,
    MAX_RETRY_ATTEMPTS,
};
use reqwest::{Client, StatusCode};
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone)]
pub struct S3ClientConfig {
    pub endpoint: String,
    pub region: String,
    pub bucket: String,
    pub access_key_id: String,
    pub secret_access_key: String,
    pub prefix: String,
    pub force_path_style: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct S3Target {
    url: String,
    host_header: String,
    canonical_uri: String,
}

#[derive(Debug, Clone)]
struct SignedHeaders {
    host: String,
    amz_date: String,
    payload_hash: String,
    authorization: String,
}

/// 纯 Rust RFC 2104 HMAC-SHA256 实现。
fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    const BLOCK_SIZE: usize = 64;
    let mut padded = [0u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        let mut hasher = Sha256::new();
        hasher.update(key);
        let digest = hasher.finalize();
        padded[..32].copy_from_slice(&digest);
    } else {
        padded[..key.len()].copy_from_slice(key);
    }

    let mut ipad = [0x36u8; BLOCK_SIZE];
    let mut opad = [0x5cu8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= padded[i];
        opad[i] ^= padded[i];
    }

    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(data);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    let outer_hash = outer.finalize();

    let mut out = [0u8; 32];
    out.copy_from_slice(&outer_hash);
    out
}

/// Howard Hinnant civil-from-days 算法：Unix 秒 → (YYYYMMDD, YYYYMMDDTHHMMSSZ)。
fn format_amz_timestamps(unix_secs: u64) -> (String, String) {
    let days = (unix_secs / 86_400) as i64;
    let secs_of_day = unix_secs % 86_400;
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64; // [0, 146096]
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let mut year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let day = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let month = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    if month <= 2 {
        year += 1;
    }

    let date_stamp = format!("{:04}{:02}{:02}", year, month, day);
    let amz_date = format!("{}T{:02}{:02}{:02}Z", date_stamp, hour, minute, second);
    (date_stamp, amz_date)
}

fn current_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn aws_uri_encode(input: &str, encode_slash: bool) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric()
            || matches!(ch, '-' | '_' | '.' | '~')
            || (!encode_slash && ch == '/')
        {
            out.push(ch);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

fn effective_region(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        "us-east-1".to_string()
    } else {
        trimmed.to_string()
    }
}

fn parse_prefix_segments(raw: &str) -> Result<Vec<String>, String> {
    let trimmed = raw.trim().trim_matches('/');
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    parse_remote_dir_segments(trimmed)
}

pub fn validate_s3_config(cfg: &S3ClientConfig) -> Result<(), String> {
    validate_remote_url(&cfg.endpoint)?;

    let bucket = cfg.bucket.trim();
    if bucket.len() < 3 || bucket.len() > 63 {
        return Err("S3 存储桶名称长度需在 3–63 个字符之间".to_string());
    }
    if bucket.starts_with('.')
        || bucket.ends_with('.')
        || bucket.starts_with('-')
        || bucket.ends_with('-')
        || bucket.contains("..")
        || bucket.contains('/')
        || bucket.contains('\\')
        || !bucket
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '.')
    {
        return Err("S3 存储桶名称仅允许小写字母、数字、连字符 (-) 和点号 (.)".to_string());
    }

    if cfg.access_key_id.trim().is_empty() {
        return Err("请填写 S3 Access Key ID".to_string());
    }
    if cfg.secret_access_key.trim().is_empty() {
        return Err("请填写 S3 Secret Access Key".to_string());
    }

    let region = effective_region(&cfg.region);
    if !region
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err(format!("非法的 S3 Region：{}", region));
    }

    let _ = parse_prefix_segments(&cfg.prefix)?;
    Ok(())
}

fn build_object_key(cfg: &S3ClientConfig, rel_segments: &[&str]) -> Result<String, String> {
    let mut parts = parse_prefix_segments(&cfg.prefix)?;
    for seg in rel_segments {
        for piece in seg.trim().trim_matches('/').split('/').filter(|p| !p.is_empty()) {
            if piece == "." || piece == ".." || piece.contains('\\') || piece.contains('\0') {
                return Err(format!("非法的 S3 对象路径: {}", seg));
            }
            parts.push(piece.to_string());
        }
    }
    Ok(parts.join("/"))
}

fn build_s3_target(cfg: &S3ClientConfig, object_key: Option<&str>) -> Result<S3Target, String> {
    let parsed = reqwest::Url::parse(cfg.endpoint.trim())
        .map_err(|_| "S3 Endpoint 地址格式无效，请检查是否以 https:// 或 http:// 开头".to_string())?;
    let scheme = parsed.scheme();
    let raw_host = parsed
        .host_str()
        .ok_or_else(|| "S3 Endpoint 缺少有效主机名".to_string())?;

    let port_suffix = match parsed.port() {
        Some(port) if !((scheme == "http" && port == 80) || (scheme == "https" && port == 443)) => {
            format!(":{}", port)
        }
        _ => String::new(),
    };

    let bucket = cfg.bucket.trim();
    let cleaned_key = object_key
        .map(|k| k.trim().trim_start_matches('/'))
        .filter(|k| !k.is_empty());

    let (host_header, canonical_uri) = if cfg.force_path_style {
        let base_path = parsed.path().trim_end_matches('/');
        let encoded_bucket = aws_uri_encode(bucket, true);
        let uri = match cleaned_key {
            Some(key) => {
                if base_path.is_empty() {
                    format!("/{}/{}", encoded_bucket, aws_uri_encode(key, false))
                } else {
                    format!(
                        "{}/{}/{}",
                        base_path,
                        encoded_bucket,
                        aws_uri_encode(key, false)
                    )
                }
            }
            None => {
                if base_path.is_empty() {
                    format!("/{}", encoded_bucket)
                } else {
                    format!("{}/{}", base_path, encoded_bucket)
                }
            }
        };
        (format!("{}{}", raw_host, port_suffix), uri)
    } else {
        let bucket_prefix = format!("{}.", bucket.to_ascii_lowercase());
        let vh_host = if raw_host.to_ascii_lowercase().starts_with(&bucket_prefix) {
            raw_host.to_string()
        } else {
            format!("{}.{}", bucket, raw_host)
        };
        let uri = match cleaned_key {
            Some(key) => format!("/{}", aws_uri_encode(key, false)),
            None => "/".to_string(),
        };
        (format!("{}{}", vh_host, port_suffix), uri)
    };

    let url = format!("{}://{}{}", scheme, host_header, canonical_uri);
    Ok(S3Target {
        url,
        host_header,
        canonical_uri,
    })
}

fn derive_signing_key(secret_key: &str, date_stamp: &str, region: &str, service: &str) -> [u8; 32] {
    let k_secret = format!("AWS4{}", secret_key);
    let k_date = hmac_sha256(k_secret.as_bytes(), date_stamp.as_bytes());
    let k_region = hmac_sha256(&k_date, region.as_bytes());
    let k_service = hmac_sha256(&k_region, service.as_bytes());
    hmac_sha256(&k_service, b"aws4_request")
}

#[allow(clippy::too_many_arguments)]
fn sign_v4(
    method: &str,
    canonical_uri: &str,
    canonical_query: &str,
    host_header: &str,
    payload: &[u8],
    region: &str,
    access_key: &str,
    secret_key: &str,
    unix_secs: u64,
) -> SignedHeaders {
    let (date_stamp, amz_date) = format_amz_timestamps(unix_secs);
    let payload_hash = sha256_hex(payload);

    let canonical_headers = format!(
        "host:{}\nx-amz-content-sha256:{}\nx-amz-date:{}\n",
        host_header, payload_hash, amz_date
    );
    let signed_headers = "host;x-amz-content-sha256;x-amz-date";

    let canonical_request = format!(
        "{}\n{}\n{}\n{}\n{}\n{}",
        method, canonical_uri, canonical_query, canonical_headers, signed_headers, payload_hash
    );

    let credential_scope = format!("{}/{}/s3/aws4_request", date_stamp, region);
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{}\n{}\n{}",
        amz_date,
        credential_scope,
        sha256_hex(canonical_request.as_bytes())
    );

    let signing_key = derive_signing_key(secret_key, &date_stamp, region, "s3");
    let signature = hex::encode(hmac_sha256(&signing_key, string_to_sign.as_bytes()));

    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={}/{}, SignedHeaders={}, Signature={}",
        access_key, credential_scope, signed_headers, signature
    );

    SignedHeaders {
        host: host_header.to_string(),
        amz_date,
        payload_hash,
        authorization,
    }
}

pub async fn s3_test_connection(client: &Client, cfg: &S3ClientConfig) -> Result<String, String> {
    validate_s3_config(cfg)?;
    let target = build_s3_target(cfg, None)?;
    let query = "list-type=2&max-keys=1";
    let url = format!("{}?{}", target.url, query);
    let region = effective_region(&cfg.region);
    let signed = sign_v4(
        "GET",
        &target.canonical_uri,
        query,
        &target.host_header,
        &[],
        &region,
        cfg.access_key_id.trim(),
        cfg.secret_access_key.trim(),
        current_unix_secs(),
    );

    let resp = client
        .get(&url)
        .header("Host", &signed.host)
        .header("x-amz-date", &signed.amz_date)
        .header("x-amz-content-sha256", &signed.payload_hash)
        .header("Authorization", &signed.authorization)
        .send()
        .await
        .map_err(|e| format!("无法连接 S3 Endpoint：{}", e))?;

    let status = resp.status();
    if status.is_success() {
        let prefix_segs = parse_prefix_segments(&cfg.prefix)?;
        let prefix_display = if prefix_segs.is_empty() {
            "根目录".to_string()
        } else {
            format!("/{}", prefix_segs.join("/"))
        };
        return Ok(format!(
            "连接成功，S3 存储桶 {} 已就绪（前缀 {}）",
            cfg.bucket.trim(),
            prefix_display
        ));
    }

    if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
        return Err("认证或权限失败：请检查 Access Key ID / Secret Access Key、Region 或存储桶读写权限".to_string());
    }
    if status == StatusCode::NOT_FOUND {
        return Err("未找到目标存储桶：请检查 Bucket 名称、Endpoint 或尝试切换 Path-Style 模式".to_string());
    }
    if status == StatusCode::MOVED_PERMANENTLY || status == StatusCode::BAD_REQUEST {
        return Err(format!(
            "请求被拒绝（HTTP {}）：请检查 Endpoint、Region 以及是否需要开启/关闭 Path-Style 模式",
            status
        ));
    }
    Err(format!("S3 服务器返回异常状态：HTTP {}", status))
}

pub async fn s3_get_bytes(
    client: &Client,
    cfg: &S3ClientConfig,
    rel_segments: &[&str],
) -> Result<Option<Vec<u8>>, String> {
    let key = build_object_key(cfg, rel_segments)?;
    let target = build_s3_target(cfg, Some(&key))?;
    let region = effective_region(&cfg.region);
    let mut last_err = String::new();

    for attempt in 0..MAX_RETRY_ATTEMPTS {
        let signed = sign_v4(
            "GET",
            &target.canonical_uri,
            "",
            &target.host_header,
            &[],
            &region,
            cfg.access_key_id.trim(),
            cfg.secret_access_key.trim(),
            current_unix_secs(),
        );
        match client
            .get(&target.url)
            .header("Host", &signed.host)
            .header("x-amz-date", &signed.amz_date)
            .header("x-amz-content-sha256", &signed.payload_hash)
            .header("Authorization", &signed.authorization)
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
                last_err = format!("S3 拉取对象失败 ({}): HTTP {}", key, status);
                if !is_retryable_status(status) || attempt + 1 >= MAX_RETRY_ATTEMPTS {
                    return Err(last_err);
                }
                let ra = resp.headers().get("retry-after").and_then(|v| v.to_str().ok());
                tokio::time::sleep(retry_backoff_duration(attempt, ra)).await;
            }
            Err(e) => {
                last_err = format!("S3 拉取对象失败 ({}): {}", key, e);
                if attempt + 1 >= MAX_RETRY_ATTEMPTS {
                    return Err(last_err);
                }
                tokio::time::sleep(retry_backoff_duration(attempt, None)).await;
            }
        }
    }
    Err(last_err)
}

pub async fn s3_put_bytes(
    client: &Client,
    cfg: &S3ClientConfig,
    rel_segments: &[&str],
    bytes: Vec<u8>,
    content_type: &str,
) -> Result<(), String> {
    let key = build_object_key(cfg, rel_segments)?;
    let target = build_s3_target(cfg, Some(&key))?;
    let region = effective_region(&cfg.region);
    let mut last_err = String::new();

    for attempt in 0..MAX_RETRY_ATTEMPTS {
        let signed = sign_v4(
            "PUT",
            &target.canonical_uri,
            "",
            &target.host_header,
            &bytes,
            &region,
            cfg.access_key_id.trim(),
            cfg.secret_access_key.trim(),
            current_unix_secs(),
        );
        match client
            .put(&target.url)
            .header("Host", &signed.host)
            .header("x-amz-date", &signed.amz_date)
            .header("x-amz-content-sha256", &signed.payload_hash)
            .header("Authorization", &signed.authorization)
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
                last_err = format!("S3 上传对象失败 ({}): HTTP {}", key, status);
                if !is_retryable_status(status) || attempt + 1 >= MAX_RETRY_ATTEMPTS {
                    return Err(last_err);
                }
                let ra = resp.headers().get("retry-after").and_then(|v| v.to_str().ok());
                tokio::time::sleep(retry_backoff_duration(attempt, ra)).await;
            }
            Err(e) => {
                last_err = format!("S3 上传对象失败 ({}): {}", key, e);
                if attempt + 1 >= MAX_RETRY_ATTEMPTS {
                    return Err(last_err);
                }
                tokio::time::sleep(retry_backoff_duration(attempt, None)).await;
            }
        }
    }
    Err(last_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hmac_sha256_matches_rfc_4231_case_2() {
        let mac = hmac_sha256(b"Jefe", b"what do ya want for nothing?");
        assert_eq!(
            hex::encode(mac),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
    }

    #[test]
    fn sigv4_signing_key_matches_aws_reference_vector() {
        let key = derive_signing_key(
            "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            "20130524",
            "us-east-1",
            "s3",
        );
        assert_eq!(
            hex::encode(key),
            "dbb893acc010964918f1fd433add87c70e8b0db6be30c1fbeafefa5ec6ba8378"
        );

        let signed = sign_v4(
            "GET",
            "/test.txt",
            "",
            "examplebucket.s3.amazonaws.com",
            &[],
            "us-east-1",
            "AKIAIOSFODNN7EXAMPLE",
            "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            1_369_353_600,
        );
        assert_eq!(signed.amz_date, "20130524T000000Z");
        assert_eq!(
            signed.payload_hash,
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            signed.authorization,
            "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=df548e2ce037944d03f3e68682813b093763996d597cf890ca3d9037fd231eb4"
        );
    }

    #[test]
    fn format_amz_timestamps_handles_epoch_and_leap_years() {
        assert_eq!(
            format_amz_timestamps(0),
            ("19700101".to_string(), "19700101T000000Z".to_string())
        );
        assert_eq!(
            format_amz_timestamps(1_369_353_600),
            ("20130524".to_string(), "20130524T000000Z".to_string())
        );
        assert_eq!(
            format_amz_timestamps(1_709_251_199),
            ("20240229".to_string(), "20240229T235959Z".to_string())
        );
    }

    #[test]
    fn s3_target_supports_path_style_and_virtual_hosted_style() {
        // Cloudflare R2 (path-style, default https port omitted)
        let r2 = S3ClientConfig {
            endpoint: "https://acct123.r2.cloudflarestorage.com:443/".to_string(),
            region: "auto".to_string(),
            bucket: "lumir-notes".to_string(),
            access_key_id: "ak".to_string(),
            secret_access_key: "sk".to_string(),
            prefix: "LumirVault".to_string(),
            force_path_style: true,
        };
        let t_r2 = build_s3_target(&r2, Some("LumirVault/.lumir/db.json.gz")).unwrap();
        assert_eq!(t_r2.host_header, "acct123.r2.cloudflarestorage.com");
        assert_eq!(t_r2.canonical_uri, "/lumir-notes/LumirVault/.lumir/db.json.gz");
        assert_eq!(
            t_r2.url,
            "https://acct123.r2.cloudflarestorage.com/lumir-notes/LumirVault/.lumir/db.json.gz"
        );

        // MinIO (path-style with non-default port preserved)
        let minio = S3ClientConfig {
            endpoint: "http://127.0.0.1:9000".to_string(),
            region: "us-east-1".to_string(),
            bucket: "lumir".to_string(),
            access_key_id: "ak".to_string(),
            secret_access_key: "sk".to_string(),
            prefix: "".to_string(),
            force_path_style: true,
        };
        let t_minio = build_s3_target(&minio, None).unwrap();
        assert_eq!(t_minio.host_header, "127.0.0.1:9000");
        assert_eq!(t_minio.canonical_uri, "/lumir");
        assert_eq!(t_minio.url, "http://127.0.0.1:9000/lumir");

        // Aliyun OSS (virtual-hosted style)
        let oss = S3ClientConfig {
            endpoint: "https://oss-cn-hangzhou.aliyuncs.com".to_string(),
            region: "oss-cn-hangzhou".to_string(),
            bucket: "my-lumir-bucket".to_string(),
            access_key_id: "ak".to_string(),
            secret_access_key: "sk".to_string(),
            prefix: "LumirVault".to_string(),
            force_path_style: false,
        };
        let t_oss = build_s3_target(&oss, Some("LumirVault/.lumir/sync-manifest.json")).unwrap();
        assert_eq!(t_oss.host_header, "my-lumir-bucket.oss-cn-hangzhou.aliyuncs.com");
        assert_eq!(t_oss.canonical_uri, "/LumirVault/.lumir/sync-manifest.json");
        assert_eq!(
            t_oss.url,
            "https://my-lumir-bucket.oss-cn-hangzhou.aliyuncs.com/LumirVault/.lumir/sync-manifest.json"
        );

        // Avoid double-prepending bucket if user already included it in endpoint
        let oss_dup = S3ClientConfig {
            endpoint: "https://my-lumir-bucket.oss-cn-hangzhou.aliyuncs.com".to_string(),
            ..oss
        };
        let t_oss_dup = build_s3_target(&oss_dup, None).unwrap();
        assert_eq!(t_oss_dup.host_header, "my-lumir-bucket.oss-cn-hangzhou.aliyuncs.com");
        assert_eq!(t_oss_dup.canonical_uri, "/");
    }

    #[test]
    fn validate_s3_config_blocks_invalid_buckets_and_ssrf() {
        let base = S3ClientConfig {
            endpoint: "https://acct.r2.cloudflarestorage.com".to_string(),
            region: "auto".to_string(),
            bucket: "lumir-vault".to_string(),
            access_key_id: "ak".to_string(),
            secret_access_key: "sk".to_string(),
            prefix: "notes".to_string(),
            force_path_style: true,
        };
        assert!(validate_s3_config(&base).is_ok());
        assert!(validate_s3_config(&S3ClientConfig { bucket: "ab".to_string(), ..base.clone() }).is_err());
        assert!(validate_s3_config(&S3ClientConfig { bucket: "UPPER".to_string(), ..base.clone() }).is_err());
        assert!(validate_s3_config(&S3ClientConfig { bucket: "a..b".to_string(), ..base.clone() }).is_err());
        assert!(validate_s3_config(&S3ClientConfig { endpoint: "http://169.254.169.254/".to_string(), ..base.clone() }).is_err());
        assert!(validate_s3_config(&S3ClientConfig { prefix: "../escape".to_string(), ..base.clone() }).is_err());
        assert!(validate_s3_config(&S3ClientConfig { prefix: "".to_string(), ..base }).is_ok());
    }
}
