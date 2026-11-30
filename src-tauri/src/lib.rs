const GUPPY_CONFIG_RAW: &str = include_str!("../../src/lib/guppyConfig.js");

fn config_val(key: &str, fallback: &str) -> String {
    for line in GUPPY_CONFIG_RAW.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix(key) {
            if let Some((_, val)) = rest.split_once(':') {
                let clean = val.trim().trim_end_matches(',').trim_matches(|c| c == '\'' || c == '"');
                if !clean.is_empty() && !clean.contains('$') {
                    return clean.to_string();
                }
            }
        }
    }
    fallback.to_string()
}

fn host_ip() -> String {
    if let Some(start) = GUPPY_CONFIG_RAW.find("const HOST_IP = [") {
        let slice = &GUPPY_CONFIG_RAW[start..];
        if let Some(end) = slice.find(']') {
            let octets: Vec<&str> = slice[17..end]
                .split(',')
                .map(|s| s.trim().trim_matches(|c| c == '\'' || c == '"'))
                .filter(|s| !s.is_empty())
                .collect();
            if octets.len() == 4 {
                return octets.join(".");
            }
        }
    }
    "127.0.0.1".to_string()
}

use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;
use tauri::Manager;

const SERVER_SCRIPT: &str = include_str!("../../server/guppy-server.mjs");

fn is_port_open(addr_str: &str) -> bool {
    if let Ok(addrs) = addr_str.to_socket_addrs() {
        for addr in addrs {
            if TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok() {
                return true;
            }
        }
    }
    false
}

fn find_node_binary() -> String {
    for candidate in [
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
        "/usr/bin/node",
    ] {
        if Path::new(candidate).exists() {
            return candidate.to_string();
        }
    }
    "node".to_string()
}

#[derive(serde::Serialize)]
struct VideoProbeResult {
    quality: String,
    width: u32,
    height: u32,
    file: String,
    bytes: u64,
}

fn read_ebml_id(buf: &[u8], pos: usize) -> Option<(u32, usize)> {
    let first = *buf.get(pos)?;
    if first == 0 { return None; }
    let mut len = 1usize;
    let mut mask = 0x80u8;
    while len <= 4 && (first & mask) == 0 { len += 1; mask >>= 1; }
    if len > 4 || pos + len > buf.len() { return None; }
    let mut id = 0u32;
    for i in 0..len { id = (id << 8) | (buf[pos + i] as u32); }
    Some((id, len))
}

fn read_ebml_vint(buf: &[u8], pos: usize) -> Option<(u64, usize)> {
    let first = *buf.get(pos)?;
    if first == 0 { return None; }
    let mut len = 1usize;
    let mut mask = 0x80u8;
    while len <= 8 && (first & mask) == 0 { len += 1; mask >>= 1; }
    if len > 8 || pos + len > buf.len() { return None; }
    let mut val = (first & (mask - 1)) as u64;
    for i in 1..len { val = (val << 8) | (buf[pos + i] as u64); }
    Some((val, len))
}

fn read_uint_be(buf: &[u8], pos: usize, size: usize) -> u32 {
    let mut v = 0u32;
    for i in 0..size.min(4) {
        if let Some(&b) = buf.get(pos + i) { v = (v << 8) | (b as u32); }
    }
    v
}

fn scan_ebml_tracks(slice: &[u8]) -> (u32, u32) {
    let mut width = 0u32;
    let mut height = 0u32;
    fn walk(buf: &[u8], mut pos: usize, end: usize, width: &mut u32, height: &mut u32) {
        while pos + 2 < end {
            let Some((id, id_len)) = read_ebml_id(buf, pos) else { break; };
            let Some((size, sz_len)) = read_ebml_vint(buf, pos + id_len) else { break; };
            let data_pos = pos + id_len + sz_len;
            let data_end = end.min(data_pos.saturating_add(size.min(end as u64) as usize));
            if id == 0xb0 && size <= 4 { *width = read_uint_be(buf, data_pos, size as usize); }
            else if id == 0xba && size <= 4 { *height = read_uint_be(buf, data_pos, size as usize); }
            else if matches!(id, 0x18538067 | 0x1654ae6b | 0xae | 0xe0) {
                walk(buf, data_pos, data_end, width, height);
            }
            if *width > 0 && *height > 0 { return; }
            if data_end <= pos { break; }
            pos = data_end;
        }
    }
    walk(slice, 0, slice.len(), &mut width, &mut height);
    (width, height)
}

struct BitReader<'a> {
    data: &'a [u8],
    bit_pos: usize,
}
impl<'a> BitReader<'a> {
    fn new(data: &'a [u8]) -> Self { Self { data, bit_pos: 0 } }
    fn read_bit(&mut self) -> Option<u32> {
        let byte = *self.data.get(self.bit_pos / 8)?;
        let bit = (byte >> (7 - (self.bit_pos % 8))) & 1;
        self.bit_pos += 1;
        Some(bit as u32)
    }
    fn read_bits(&mut self, n: usize) -> Option<u32> {
        let mut v = 0u32;
        for _ in 0..n { v = (v << 1) | self.read_bit()?; }
        Some(v)
    }
    fn read_ue(&mut self) -> Option<u32> {
        let mut zeros = 0usize;
        while self.read_bit()? == 0 {
            zeros += 1;
            if zeros > 24 { return None; }
        }
        let suffix = if zeros > 0 { self.read_bits(zeros)? } else { 0 };
        Some((1u32 << zeros) - 1 + suffix)
    }
    fn read_se(&mut self) -> Option<i32> {
        let code = self.read_ue()?;
        let val = ((code + 1) / 2) as i32;
        Some(if code % 2 == 0 { -val } else { val })
    }
}

fn scan_h264_sps(buf: &[u8]) -> (u32, u32) {
    for i in 0..buf.len().saturating_sub(16) {
        if buf[i] == 0x00 && buf[i + 1] == 0x00 && buf[i + 2] == 0x01 && (buf[i + 3] & 0x1f) == 7 {
            // Strip emulation prevention bytes (0x00 0x00 0x03 -> 0x00 0x00)
            let mut rbsp = Vec::with_capacity(64);
            let slice = &buf[i + 4..buf.len().min(i + 128)];
            let mut j = 0;
            while j < slice.len() {
                if j + 2 < slice.len() && slice[j] == 0x00 && slice[j + 1] == 0x00 && slice[j + 2] == 0x03 {
                    rbsp.push(0x00);
                    rbsp.push(0x00);
                    j += 3;
                } else {
                    rbsp.push(slice[j]);
                    j += 1;
                }
            }
            let mut br = BitReader::new(&rbsp);
            let Some(profile_idc) = br.read_bits(8) else { continue; };
            let _ = br.read_bits(8); // constraint flags + reserved
            let _ = br.read_bits(8); // level_idc
            if br.read_ue().is_none() { continue; } // seq_parameter_set_id
            if matches!(profile_idc, 100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134) {
                let Some(chroma) = br.read_ue() else { continue; };
                if chroma == 3 { let _ = br.read_bit(); }
                let _ = br.read_ue(); // bit_depth_luma_minus8
                let _ = br.read_ue(); // bit_depth_chroma_minus8
                let _ = br.read_bit(); // qpprime_y_zero_transform_bypass_flag
                if br.read_bit() == Some(1) {
                    let count = if chroma != 3 { 8 } else { 12 };
                    for _ in 0..count {
                        if br.read_bit() == Some(1) {
                            let size = if count < 6 { 16 } else { 64 };
                            let mut last = 8i32;
                            let mut next = 8i32;
                            for _ in 0..size {
                                if next != 0 {
                                    let Some(delta) = br.read_se() else { break; };
                                    next = (last + delta + 256) % 256;
                                }
                                last = if next == 0 { last } else { next };
                            }
                        }
                    }
                }
            }
            let _ = br.read_ue(); // log2_max_frame_num_minus4
            let Some(poc_type) = br.read_ue() else { continue; };
            if poc_type == 0 {
                let _ = br.read_ue();
            } else if poc_type == 1 {
                let _ = br.read_bit();
                let _ = br.read_se();
                let _ = br.read_se();
                let Some(n) = br.read_ue() else { continue; };
                for _ in 0..n.min(64) { let _ = br.read_se(); }
            }
            let _ = br.read_ue(); // max_num_ref_frames
            let _ = br.read_bit(); // gaps_in_frame_num_value_allowed_flag
            let Some(pic_w_mbs) = br.read_ue() else { continue; };
            let Some(pic_h_map) = br.read_ue() else { continue; };
            let Some(frame_mbs_only) = br.read_bit() else { continue; };
            if frame_mbs_only == 0 { let _ = br.read_bit(); }
            let _ = br.read_bit(); // direct_8x8_inference_flag
            let mut crop_l = 0u32;
            let mut crop_r = 0u32;
            let mut crop_t = 0u32;
            let mut crop_b = 0u32;
            if br.read_bit() == Some(1) {
                crop_l = br.read_ue().unwrap_or(0);
                crop_r = br.read_ue().unwrap_or(0);
                crop_t = br.read_ue().unwrap_or(0);
                crop_b = br.read_ue().unwrap_or(0);
            }
            let w = (pic_w_mbs + 1) * 16 - (crop_l + crop_r) * 2;
            let h = (2 - frame_mbs_only) * (pic_h_map + 1) * 16 - (crop_t + crop_b) * 2;
            if (160..=8192).contains(&w) && (120..=4320).contains(&h) {
                return (w, h);
            }
        }
    }
    (0, 0)
}

fn scan_mpeg_seq_header(buf: &[u8]) -> (u32, u32) {
    for i in 0..buf.len().saturating_sub(8) {
        if buf[i] == 0x00 && buf[i + 1] == 0x00 && buf[i + 2] == 0x01 && buf[i + 3] == 0xb3 {
            let b4 = buf[i + 4] as u32;
            let b5 = buf[i + 5] as u32;
            let b6 = buf[i + 6] as u32;
            let w = (b4 << 4) | (b5 >> 4);
            let h = ((b5 & 0x0f) << 8) | b6;
            if (160..=8192).contains(&w) && (120..=4320).contains(&h) {
                return (w, h);
            }
        }
    }
    (0, 0)
}

fn probe_native_dims(file_path: &Path) -> (u32, u32) {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(file_path) else { return (0, 0); };
    let file_len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let head_len = file_len.min(4_194_304) as usize;
    let mut head = vec![0u8; head_len];
    if f.read_exact(&mut head).is_err() { return (0, 0); }

    let is_ebml = head.len() >= 4 && head[0..4] == [0x1a, 0x45, 0xdf, 0xa3];
    let is_mp4 = head.len() >= 8 && &head[4..8] == b"ftyp";
    let is_avi = head.len() >= 12 && &head[0..4] == b"RIFF" && &head[8..12] == b"AVI ";
    let is_mpeg_ps = head.len() >= 4 && head[0..3] == [0x00, 0x00, 0x01] && matches!(head[3], 0xba | 0xb3);
    let is_mpeg_ts = head.len() >= 377 && head[0] == 0x47 && head[188] == 0x47 && head[376] == 0x47;

    if is_ebml {
        let (w, h) = scan_ebml_tracks(&head);
        if w > 0 && h > 0 { return (w, h); }
        if file_len > head_len as u64 {
            let tail_len = file_len.min(2_097_152) as usize;
            if f.seek(SeekFrom::End(-(tail_len as i64))).is_ok() {
                let mut tail = vec![0u8; tail_len];
                if f.read_exact(&mut tail).is_ok() {
                    for i in 0..tail.len().saturating_sub(12) {
                        if tail[i..i + 4] == [0x16, 0x54, 0xae, 0x6b] {
                            let (tw, th) = scan_ebml_tracks(&tail[i..]);
                            if tw > 0 && th > 0 { return (tw, th); }
                        }
                    }
                }
            }
        }
    }

    if is_mp4 {
        let scan_mp4_atoms = |buf: &[u8]| -> (u32, u32) {
            let mut best_w = 0u32;
            let mut best_h = 0u32;
            for i in 0..buf.len().saturating_sub(104) {
                let tag = &buf[i + 4..i + 8];
                if tag == b"tkhd" {
                    let w_off = if buf[i + 8] == 1 { i + 96 } else { i + 84 };
                    if w_off + 8 <= buf.len() {
                        let w = u16::from_be_bytes([buf[w_off], buf[w_off + 1]]) as u32;
                        let h = u16::from_be_bytes([buf[w_off + 4], buf[w_off + 5]]) as u32;
                        if (160..=8192).contains(&w) && (120..=4320).contains(&h) && w * h > best_w * best_h {
                            best_w = w;
                            best_h = h;
                        }
                    }
                } else if matches!(tag, b"avc1" | b"mp4v" | b"hev1" | b"hvc1" | b"vp09") && i + 36 <= buf.len() {
                    let w = u16::from_be_bytes([buf[i + 32], buf[i + 33]]) as u32;
                    let h = u16::from_be_bytes([buf[i + 34], buf[i + 35]]) as u32;
                    if (160..=8192).contains(&w) && (120..=4320).contains(&h) && w * h > best_w * best_h {
                        best_w = w;
                        best_h = h;
                    }
                }
            }
            (best_w, best_h)
        };
        let mut pos = 0u64;
        let mut hdr = [0u8; 16];
        while pos + 8 <= file_len && f.seek(SeekFrom::Start(pos)).is_ok() {
            let n = f.read(&mut hdr).unwrap_or(0);
            if n < 8 { break; }
            let mut box_size = u32::from_be_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]) as u64;
            let box_type = &hdr[4..8];
            let mut hdr_len = 8u64;
            if box_size == 1 && n >= 16 {
                box_size = u64::from_be_bytes([hdr[8], hdr[9], hdr[10], hdr[11], hdr[12], hdr[13], hdr[14], hdr[15]]);
                hdr_len = 16;
            } else if box_size == 0 {
                box_size = file_len - pos;
            }
            if box_type == b"moov" {
                let read_len = box_size.min(16_777_216) as usize;
                if f.seek(SeekFrom::Start(pos)).is_ok() {
                    let mut moov = vec![0u8; read_len];
                    if f.read_exact(&mut moov).is_ok() {
                        let (mw, mh) = scan_mp4_atoms(&moov);
                        if mw > 0 && mh > 0 { return (mw, mh); }
                    }
                }
                break;
            }
            if box_size < hdr_len { break; }
            pos = pos.saturating_add(box_size);
        }
        let (hw, hh) = scan_mp4_atoms(&head);
        if hw > 0 && hh > 0 { return (hw, hh); }
    }

    if is_avi {
        for i in 0..head.len().saturating_sub(48) {
            if &head[i..i + 4] == b"avih" {
                let w = u32::from_le_bytes([head[i + 40], head[i + 41], head[i + 42], head[i + 43]]);
                let h = u32::from_le_bytes([head[i + 44], head[i + 45], head[i + 46], head[i + 47]]);
                if (160..=8192).contains(&w) && (120..=4320).contains(&h) {
                    return (w, h);
                }
            }
        }
    }

    if is_mpeg_ps || is_mpeg_ts {
        let (mw, mh) = scan_mpeg_seq_header(&head);
        if mw > 0 && mh > 0 { return (mw, mh); }
        let (hw, hh) = scan_h264_sps(&head);
        if hw > 0 && hh > 0 { return (hw, hh); }
    }

    if Path::new("/usr/bin/mdls").exists() {
        if let (Ok(wo), Ok(ho)) = (
            Command::new("/usr/bin/mdls").args(["-raw", "-name", "kMDItemPixelWidth"]).arg(file_path).output(),
            Command::new("/usr/bin/mdls").args(["-raw", "-name", "kMDItemPixelHeight"]).arg(file_path).output(),
        ) {
            let w: u32 = String::from_utf8_lossy(&wo.stdout).trim().parse().unwrap_or(0);
            let h: u32 = String::from_utf8_lossy(&ho.stdout).trim().parse().unwrap_or(0);
            if w > 0 && h > 0 { return (w, h); }
        }
    }
    (0, 0)
}

#[tauri::command]
async fn probe_video_resolution(folder_path: String) -> Result<VideoProbeResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
    let dir = Path::new(folder_path.trim());
    if !dir.exists() {
        return VideoProbeResult { quality: String::new(), width: 0, height: 0, file: String::new(), bytes: 0 };
    }
    if dir.is_file() {
        let best_size = std::fs::metadata(dir).map(|m| m.len()).unwrap_or(0);
        let file_name = dir.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
        let (width, height) = probe_native_dims(dir);
        let quality = if width == 0 || height == 0 { String::new() } else if width >= 3800 || height >= 2100 { "2160p".to_string() } else if width >= 1900 || height >= 1000 { "1080p".to_string() } else if width >= 1200 || height >= 700 { "720p".to_string() } else if height >= 540 { "576p".to_string() } else { "480p".to_string() };
        return VideoProbeResult { quality, width, height, file: file_name, bytes: best_size };
    }
    if !dir.is_dir() {
        return VideoProbeResult { quality: String::new(), width: 0, height: 0, file: String::new(), bytes: 0 };
    }
    let mut scan_dirs = vec![dir.to_path_buf()];
    if let Ok(rd) = std::fs::read_dir(dir) {
        for ent in rd.flatten() {
            let p = ent.path();
            if p.is_dir() && !ent.file_name().to_string_lossy().starts_with('.') {
                scan_dirs.push(p);
            }
        }
    }
    let mut best_file = None;
    let mut best_size = 0u64;
    for d in scan_dirs {
        if let Ok(rd) = std::fs::read_dir(d) {
            for ent in rd.flatten() {
                let p = ent.path();
                if !p.is_file() || ent.file_name().to_string_lossy().starts_with('.') { continue; }
                let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
                if !matches!(ext.as_str(), "mkv" | "mp4" | "avi" | "mov" | "m4v" | "wmv" | "ts" | "webm" | "vob" | "mpg" | "mpeg") { continue; }
                let sz = ent.metadata().map(|m| m.len()).unwrap_or(0);
                if sz >= best_size {
                    best_size = sz;
                    best_file = Some(p);
                }
            }
        }
    }
    let Some(video_path) = best_file else {
        return VideoProbeResult { quality: String::new(), width: 0, height: 0, file: String::new(), bytes: 0 };
    };
    let file_name = video_path.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
    let (width, height) = probe_native_dims(&video_path);
    let quality = if width == 0 || height == 0 {
        String::new()
    } else if width >= 3800 || height >= 2100 {
        "2160p".to_string()
    } else if width >= 1900 || height >= 1000 {
        "1080p".to_string()
    } else if width >= 1200 || height >= 700 {
        "720p".to_string()
    } else if height >= 540 {
        "576p".to_string()
    } else {
        "480p".to_string()
    };
    VideoProbeResult { quality, width, height, file: file_name, bytes: best_size }
    }).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn find_missing_sidecar_folders(folder_paths: Vec<String>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
    let mut missing = Vec::new();
    for folder in folder_paths {
        let dir = Path::new(&folder);
        let Ok(rd) = std::fs::read_dir(dir) else { continue; };
        let mut has_poster = false;
        let mut has_nfo = false;
        for ent in rd.flatten() {
            let name = ent.file_name().to_string_lossy().to_ascii_lowercase();
            if name == "poster.jpg" || name == "poster.png" {
                has_poster = true;
            } else if name.ends_with(".nfo") {
                has_nfo = true;
            }
            if has_poster && has_nfo { break; }
        }
        if !has_poster || !has_nfo {
            missing.push(folder);
        }
    }
    missing
    }).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn mount_shared_drive() -> Result<String, String> {
    if Path::new(&config_val("hostJellyRoot", "/Volumes/media/jelly")).exists() || Path::new(&config_val("localShareMount", "/Volumes/jelly")).exists() {
        return Ok("Mounted".to_string());
    }
    let output = Command::new("osascript")
        .args([
            "-e",
            &format!("mount volume \"smb://{}@{}/{}\"", config_val("smbUser", "guppy"), host_ip(), config_val("smbShareName", "jelly")),
        ])
        .output()
        .map_err(|e| e.to_string())?;

    if output.status.success() || Path::new(&config_val("localShareMount", "/Volumes/jelly")).exists() {
        Ok("Mounted".to_string())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .invoke_handler(tauri::generate_handler![mount_shared_drive, probe_video_resolution, find_missing_sidecar_folders])
        .setup(|app| {
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png")) {
                    let _ = window.set_icon(icon);
                }
            }

            let app_data_dir = app.path().app_data_dir().ok();
            let has_local_db = app_data_dir
                .as_ref()
                .map(|d| d.join("local_media.db").exists())
                .unwrap_or(false);

            std::thread::spawn(move || {
                if has_local_db {
                    // Host Mac (Mac #1): auto-start embedded LAN server on port 3456 if not already running
                    let local_addr: SocketAddr = "127.0.0.1:3456".parse().unwrap();
                    if TcpStream::connect_timeout(&local_addr, Duration::from_millis(250)).is_err() {
                        let script_path = "/tmp/guppy-server.mjs";
                        if std::fs::write(script_path, SERVER_SCRIPT).is_ok() {
                            let node_bin = find_node_binary();
                            let _ = Command::new(node_bin)
                                .arg(script_path)
                                .stdin(Stdio::null())
                                .stdout(Stdio::null())
                                .stderr(Stdio::null())
                                .spawn();
                        }
                    }
                } else if is_port_open(&format!("{}:{}", host_ip(), config_val("hostPort", "3456"))) || is_port_open(&format!("{}:{}", config_val("hostMdns", "localhost"), config_val("hostPort", "3456"))) {
                    // Client Mac (Mac #2): auto-mount /Volumes/jelly if not already mounted
                    if !Path::new(&config_val("hostJellyRoot", "/Volumes/media/jelly")).exists() && !Path::new(&config_val("localShareMount", "/Volumes/jelly")).exists() {
                        let _ = Command::new("osascript")
                            .args([
                                "-e",
                                &format!("try\nmount volume \"smb://{}@{}/{}\"\nend try", config_val("smbUser", "guppy"), host_ip(), config_val("smbShareName", "jelly")),
                            ])
                            .stdin(Stdio::null())
                            .stdout(Stdio::null())
                            .stderr(Stdio::null())
                            .spawn();
                    }
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let _ = Command::new("pkill").args(["-f", "/tmp/guppy-server.mjs"]).spawn();
                window.app_handle().exit(0);
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
