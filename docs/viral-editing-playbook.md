# AutoClip Viral Short-Form Editing & Curation Playbook

Dokumen ini menyimpan hasil riset empiris dari akun benchmark `@dilsonclipstimothy` (47 video, 42 *settled* per 13 Desember 2026) dan menjadi standar produksi resmi untuk pipeline AI & FFmpeg di **AutoClip**.

---

## 1. Benchmark Data: Mengapa Video #1 Menembus 123.300 Views (26× Median)

| Metrik | Video #1 Viral (`7678826815263165716`) | Rata-rata Top 15 Viral | Rata-rata Bottom 15 Low-View | Same-Day Low 1 (`7678546336232262933`) | Same-Day Low 2 (`7678799646126361876`) | Lowest Ever (`7679692642812235029`) |
|---|---:|---:|---:|---:|---:|---:|
| **Views** | **123.300** | 38.660 | 1.247 | 607 | 727 | 446 |
| **Durasi** | **27s** | 27,0s (med 26s) | 27,0s (med 25s) | 16s | 29s | 24s |
| **Like Rate** | **12,00%** | 12,72% | 9,79% | 7,74% | 8,67% | 8,30% |
| **Komentar** | **85** (0,069%) | 25 | 1 | 0 | 0 | 0 |
| **Share / Repost Rate** | **1,34%** (1.647) | **0,79%** | **0,36%** | 0,16% | 0,55% | 0,22% |

### Temuan Utama
1. **Share / Repost Rate adalah sinyal distribusi terkuat** (`1,34%` vs rata-rata low-view `0,36%`, hampir **4× lipat**). Penonton me-repost klip yang berfungsi sebagai *self-reminder* (*"ini gue banget"*) tanpa merasa malu untuk membagikannya.
2. **Durasi optimal berada di 22–35 detik** (*sweet spot* 26–27s), padat dari detik 0:00 (nol detik *dead air*) langsung ke hook-to-payoff.
3. **Psikologi Hook 0–3 Detik:**
   - **Menang:** *Direct personal call-out* memakai sudut pandang kedua (*"lu / kamu"*) yang menangkap basah adegan keseharian spesifik penonton (*"tidur, scrolling TikTok, buka YouTube, dapat semangat dikit habis itu hilang"*).
   - **Kalah:** Klise motivasi generik (*"jangan bandingin diri lu dengan orang lain"*, *"besok lu bisa pilih mau sedih atau bahagia"*) atau rumus teknis kering di 2 detik awal.
4. **FYP-Safe (Tanpa Makian Kasar Eksplisit):** Klip dengan kata umpatan eksplisit pada audio/subtitle rentan terkena supresi distribusi FYP (~700–800 views). Pilih bahasa tegas dan menohok tanpa makian vulgar.
5. **Visual Bersih (Anti Over-Editing):** Tanpa kotak banner hitam besar menutupi layar, tanpa stiker meme, tanpa *glow*/stroke tebal atau *horizontal motion-blur* pada subtitle, dan tanpa *color grading* over-contrast.

---

## 2. Spesifikasi Teknis Produksi & Pemetaan ke Codebase

| Elemen | Spesifikasi Viral Playbook | Implementasi di AutoClip |
|---|---|---|
| **Subtitle Style** | **1 kata per tampil**, **ALL CAPS**, putih murni (`#FFFFFF`), sans-serif tebal (`Montserrat` / `DejaVu Sans` Bold), *soft dark drop shadow* (`Outline=1.5`, `Shadow=5`), tanpa kotak background, posisi **tengah layar (`Alignment=5`)**, animasi pop-in 80ms tanpa blur. | `worker/media/subtitle.py` → `build_viral_single_word_ass()`, `SUBTITLE_STYLE=viral` (default). |
| **Camera Movement** | Wajah terkunci stabil di tengah + **slow continuous push-in zoom (`1.00× → 1.08×`)** dengan percepatan klimaks di 2 detik terakhir. | `worker/media/cutter.py` → `build_push_in_zoom_filter()`, `ENABLE_CAMERA_ZOOM=true` (default). |
| **Transitions** | Pembuka cepat (*fade-in* `0.45s` tanpa *dead air*) dan penutup halus (*fade-out* `0.55s`). | `worker/media/cutter.py` → `build_fade_filter()`. |
| **Hook Banner** | Layar bersih minimalis tanpa kotak hitam di atas layar. Jika diaktifkan manual, tiap baris dirender sebagai `drawtext` terpisah (tanpa `\n` inline) agar bebas bug *tofu box* `□` di FFmpeg 6.1+ / HarfBuzz Ubuntu. | `worker/config.py` → `ENABLE_HOOK_BANNER=false` (default); `worker/media/cutter.py` → `build_hook_banner_filter()`. |
| **AI Curation (Stage 3)** | Prioritaskan *sweet-spot* 22–35 detik, *direct personal call-out* + adegan spesifik, *high repost/share intent*, dan *FYP-safe* bebas makian eksplisit. | `worker/ai_pipeline/stage3_curate.py` → `build_stage3_system_instruction()` & `build_stage3_prompt()`. |
| **Font di CI Runner** | Pasang font sans-serif tebal (`fonts-dejavu-core` + `fonts-liberation` / `fonts-roboto`) di `ubuntu-latest` agar `libass` tidak jatuh ke font tipis. | `.github/workflows/daily_clipper.yml` & `.github/workflows/rerender_clip.yml`. |

---

## 3. Catatan Operasional Penting
- **Bug FFmpeg `drawtext` `\n` (`□` tofu box):** Jangan pernah menggabungkan teks multi-baris dengan `"\n"` di dalam satu argumen `drawtext=text='...'` pada FFmpeg 6.1+ di Ubuntu 24.04 — selalu pecah menjadi satu filter `drawtext` per baris.
- **Konfigurasi Override:** Semua preset di atas aktif secara default, tetapi tetap bisa di-override melalui environment variables / GitHub Repository Variables:
  - `SUBTITLE_STYLE=viral` (atau `karaoke` untuk gaya karaoke multi-kata lama)
  - `ENABLE_CAMERA_ZOOM=true` (atau `false`)
  - `ENABLE_HOOK_BANNER=false` (atau `true` untuk mengaktifkan kembali banner teks atas)

---

## 4. Arsitektur Self-Learning Loop v2 (Adaptive Memory)
Playbook statis di atas berfungsi sebagai *cold-start prior*. Seiring klip dipublikasikan dan disinkronkan oleh `sync_analytics.yml`, Stage 3 (`worker/ai_pipeline/stage3_curate.py`) otomatis berevolusi menggunakan 3 sinyal dari tabel `clips` di Supabase (tanpa migrasi skema baru):

1. **Positive Few-Shot Winners (`get_top_performing_clips`)**: Top 5 klip `PUBLISHED` dengan `views_count` tertinggi dikirim sebagai referensi pola hook & copywriting yang berhasil.
2. **Negative Anti-Examples (`get_negative_feedback_clips`)**: Hingga 3 klip yang **ditolak admin (`REJECTED`)** di `/review` dan/atau klip `PUBLISHED` berumur `>= 7 hari` (*settled* & tersinkronisasi) dengan `views_count` terendah dikirim sebagai pola yang wajib dihindari (`Negative Anti-Examples`).
3. **Adaptive Winning Duration (`derive_dynamic_duration_window`)**: Begitu tersedia `>= 2` klip pemenang dengan durasi valid, Stage 3 menghitung jendela durasi adaptif dari median durasi klip terbaik akun Anda sendiri (`median - 6s` s/d `median + 8s`, dibatasi `15–90s`); saat *cold-start* (< 2 klip), otomatis memakai *playbook default* **22–35 detik**.
4. **Guardrail Render**: Filter FFmpeg & ASS tetap dikontrol secara deterministik melalui preset teruji (`SUBTITLE_STYLE`, `ENABLE_CAMERA_ZOOM`, `ENABLE_HOOK_BANNER`), tidak dimutasi bebas oleh LLM agar bebas *render crash*.
