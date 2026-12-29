# AutoClip — Serverless Auto-Clipper ($0/bulan)

Sistem otomatisasi pemotong video YouTube menjadi klip vertikal 9:16 (*Shorts / Reels / TikTok*) berbasis **Google Gemini Free Tier**, **GitHub Actions**, **Supabase**, **Cloudflare R2**, dan **Next.js 15 (Vercel)**.

---

## Arsitektur & Alur Kerja

```text
YouTube / RSS ──▶ Supabase (video_queue) ──▶ GitHub Actions (Python Worker)
                                                │  ├─ Gemini 3-Stage AI Pipeline
                                                │  ├─ FFmpeg 9:16 + Face Tracking + Whisper Karaoke
                                                │  └─ Upload .mp4 ──▶ Cloudflare R2
                                                ▼
Admin (Vercel Dashboard / Telegram) ──▶ Approve / Re-Trim / Reject
                                                │
                                                ▼
                                     GitHub Actions (Publisher)
                                     ├─ YouTube Shorts (OAuth2 + publishAt)
                                     ├─ Instagram Reels (Graph API)
                                     ├─ TikTok (Content Posting API v2)
                                     └─ Auto-Cleanup R2 + Weekly Analytics Loop
```

### 5 GitHub Actions Workflows (`.github/workflows/`)

| Workflow | Jadwal / Trigger | Fungsi |
|---|---|---|
| `daily_clipper.yml` | Harian `00:00 UTC` (`07:00 WIB`) + `workflow_dispatch` | Klaim 1 antrean FIFO dari Supabase, jalankan 3-stage Gemini (`gemini-3.5-flash-lite` → `gemini-3.8-flash` → `gemini-4-hydrogen` + *few-shot* analitik), render 9:16 (*face-tracking* / *split-screen*, *hook banner* opsional, watermark opsional, subtitle `.ass`), unggah ke R2, simpan `PENDING_REVIEW`, kirim pratinjau Telegram opsional. |
| `publish_clip.yml` | Setiap jam (`0 * * * *`) + `workflow_dispatch` (`clip_id`) | Publikasi paralel ke YouTube Shorts, Instagram Reels, dan TikTok. Mode cron (`--process-due`) memproses klip terjadwal (**Smart Scheduler**). Objek `.mp4` di R2 otomatis dihapus hanya jika seluruh target platform selesai (`PUBLISHED`/`SKIPPED`). |
| `rerender_clip.yml` | `workflow_dispatch` (`clip_id`) | **Re-Trim** timestamp baru tanpa memanggil ulang Gemini AI; render ulang segmen, unggah key R2 baru (bebas cache CDN), dan hapus objek R2 lama. |
| `rss_ingest.yml` | Setiap 6 jam (`0 */6 * * *`) + `workflow_dispatch` | Memantau tabel `monitored_channels` via Atom RSS Feed YouTube dan melakukan *enqueue* idempoten ke `video_queue`. |
| `sync_analytics.yml` | Mingguan Minggu `02:00 UTC` + `workflow_dispatch` | Menarik metrik `views`, `likes`, `comments` dari YouTube/IG/TikTok untuk klip `PUBLISHED` sebagai umpan balik *self-learning few-shot* Stage 3. |

> **Standar Kurasi & Editing Viral:** Lihat [docs/viral-editing-playbook.md](docs/viral-editing-playbook.md) untuk rujukan formula hook, subtitle 1-kata ALL CAPS tengah layar, kamera *slow push-in zoom*, dan aturan *FYP-safe* yang diterapkan di worker.

---

## Checklist Setup Produksi ($0/bulan)

### 1. Supabase (Database & State)
- [ ] Buat proyek baru di [Supabase](https://supabase.com/).
- [ ] Buka **SQL Editor** → jalankan seluruh isi `supabase/migrations/0001_initial_schema.sql`.
  - Membuat tabel `video_queue`, `clips`, `monitored_channels`, `ai_logs` dengan **Strict RLS Deny-by-Default** (`anon`/`authenticated` di-revoke; akses hanya via `service_role`).
- [ ] Catat `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, dan `SUPABASE_SERVICE_ROLE_KEY` dari **Project Settings → API**.

### 2. Cloudflare R2 (Penyimpanan Sementara `.mp4`)
- [ ] Buat bucket R2 (mis. `autoclip-media`) di [Cloudflare Dashboard](https://dash.cloudflare.com/).
- [ ] Aktifkan **Public Development URL (`r2.dev`)** atau Custom Domain pada bucket untuk `R2_PUBLIC_URL`.
- [ ] Buat **R2 API Token** (izin *Object Read & Write* pada bucket tersebut) dan catat `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL`.

### 3. Google AI Studio (Gemini Free Tier)
- [ ] Buat API key di [Google AI Studio](https://aistudio.google.com/apikey) untuk `GEMINI_API_KEY`.
- [ ] Default model Free Tier di `worker/config.py`: `gemini-3.5-flash-lite` (Stage 1), `gemini-3.8-flash` (Stage 2), `gemini-4-hydrogen` (Stage 3) dengan retry otomatis `>= 65s` untuk limit RPM.

### 4. OAuth Publisher (YouTube, Instagram, TikTok)
- [ ] **YouTube Shorts:** Buat OAuth2 Client di Google Cloud Console (aktifkan *YouTube Data API v3*, scope `youtube.upload` & `youtube.readonly`), lalu ambil `YT_CLIENT_ID`, `YT_CLIENT_SECRET`, dan `YT_REFRESH_TOKEN`.
- [ ] **Instagram Reels:** Hubungkan akun Instagram Professional ke Facebook Page, buat App di Meta Developers dengan izin `instagram_content_publish` & `instagram_basic`, lalu catat `IG_USER_ID` dan long-lived `IG_ACCESS_TOKEN`.
- [ ] **TikTok:** Buat App di TikTok for Developers (aktifkan *Content Posting API v2* & *Video Query API*), lalu catat `TIKTOK_ACCESS_TOKEN`. Default aman memakai `TIKTOK_POST_MODE=inbox` dan `TIKTOK_UPLOAD_SOURCE=FILE_UPLOAD`.

### 5. Telegram Bot (Opsional)
- [ ] Buat bot via `@BotFather` untuk mendapatkan `TELEGRAM_BOT_TOKEN`.
- [ ] Ambil `TELEGRAM_CHAT_ID` akun/grup admin Anda agar worker mengirim pratinjau klip otomatis setelah render harian.

### 6. GitHub Repository Secrets & Variables
Masuk ke **Settings → Secrets and variables → Actions**:

**Secrets (Wajib untuk Cloud):**
- `GEMINI_API_KEY`
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL`

**Secrets (Opsional sesuai fitur):**
- `YOUTUBE_COOKIES_TXT` — isi file Netscape `cookies.txt` jika `yt-dlp` terkena bot-check di runner GitHub. **Tips agar tidak cepat ter-rotate oleh Google:** ekspor `cookies.txt` dari jendela **Incognito/Private** menggunakan akun YouTube khusus, lalu langsung tutup jendela Incognito tanpa logout.
- `YT_DLP_PROXY` — URL proxy opsional (mis. `http://user:pass@host:port`) jika IP datacenter GitHub Actions tetap diblokir YouTube.
- `YT_CLIENT_ID`, `YT_CLIENT_SECRET`, `YT_REFRESH_TOKEN`
- `IG_USER_ID`, `IG_ACCESS_TOKEN`
- `TIKTOK_ACCESS_TOKEN`
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`

**Variables (Opsional, nilai default sudah aman):**
- `WATERMARK_TEXT` (kosong / nonaktif), `ENABLE_SUBTITLES` (`true`), `WHISPER_MODEL_SIZE` (`small`)
- `ENABLE_FACE_TRACKING` (`true`), `FACE_TRACKING_SAMPLE_FPS` (`2.0`), `FEW_SHOT_TOP_CLIPS_LIMIT` (`5`)
- `YT_PRIVACY_STATUS` (`private`), `IG_GRAPH_BASE_URL` (`https://graph.facebook.com/v21.0`)
- `TIKTOK_POST_MODE` (`inbox`), `TIKTOK_PRIVACY_LEVEL` (`SELF_ONLY`), `TIKTOK_UPLOAD_SOURCE` (`FILE_UPLOAD`)

### 7. Deploy Dashboard Next.js ke Vercel (`web/`)
- [ ] Import repositori ke [Vercel](https://vercel.com/) dan atur **Root Directory** ke `web`.
- [ ] Buat GitHub Fine-Grained Personal Access Token (`GITHUB_PAT`) dengan izin **Actions: Read and write** pada repositori ini.
- [ ] Isi seluruh Environment Variables dari `web/.env.example`:
  - `ADMIN_PASSWORD` & `SESSION_SECRET` (acak minimal 32 karakter)
  - `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
  - `GITHUB_PAT`, `GITHUB_OWNER`, `GITHUB_REPO`, `GITHUB_WORKFLOW_REF` (`main`)
  - `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL`
- [ ] Deploy dan login melalui `/login` untuk mengelola antrean (`/`), kurasi & *publish* (`/review`), serta galeri analitik (`/gallery`).

---

## Pengembangan & Verifikasi Lokal

### Prasyarat
- Python 3.11+ & `ffmpeg` di PATH (Windows: `winget install Gyan.FFmpeg`)
- Node.js 20+ & npm

### 1. Python Worker (`worker/`)
```powershell
# Setup virtual environment & dependensi
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r worker/requirements.txt

# Salin template env dan isi GEMINI_API_KEY (serta Supabase/R2 untuk mode cloud)
Copy-Item .env.example .env

# Jalankan seluruh unit test offline
.\.venv\Scripts\python.exe -m pytest worker\tests -v

# Uji coba lokal (tanpa Supabase/R2, output ke ./output_clips)
.\.venv\Scripts\python.exe -m worker.main_clipper --url "https://www.youtube.com/watch?v=VIDEO_ID"

# Mode cloud worker (klaim antrean dari Supabase)
.\.venv\Scripts\python.exe -m worker.main_clipper
```

### 2. Next.js Web Dashboard (`web/`)
```powershell
# Install dependensi & salin template env
npm --prefix web install
Copy-Item web\.env.example web\.env.local

# Jalankan dev server lokal (http://localhost:3000)
npm --prefix web run dev

# Verifikasi unit test, typecheck, dan production build
npm --prefix web test
npm --prefix web run typecheck
npm --prefix web run build
```

## Self-Hosted Runner & Local Rerender (0 Kuota GitHub Actions)

Workflow `.github/workflows/rerender_clip.yml` secara default diarahkan ke `self-hosted` runner agar proses edit subtitle dan Re-Trim tidak memotong kuota bulanan GitHub Actions cloud.

### 1. Setup Self-Hosted Runner di PC Lokal
1. Pastikan `python` (3.11+), `ffmpeg`, dan dependencies di `worker/requirements.txt` sudah terpasang di PC Anda.
2. Buka **GitHub Repository -> Settings -> Actions -> Runners -> New self-hosted runner**.
3. Ikuti perintah download & konfigurasi runner di OS Anda (Windows/Linux), lalu jalankan `./run.sh` (atau install sebagai service agar aktif di background).
4. Setelah runner berstatus **Idle**, setiap klik **Simpan & Rerender Subtitle** atau **Terapkan Re-Trim** di Web Dashboard akan otomatis dieksekusi oleh PC Anda.

### 2. Fallback Manual via CLI Lokal
Anda juga dapat menjalankan rerender secara manual tanpa GitHub Actions:
```bash
python -m worker.main_rerender --clip-id "<CLIP_UUID>" --mode subtitle_only
```
