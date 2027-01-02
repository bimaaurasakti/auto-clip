import { NextRequest, NextResponse } from "next/server";
import { getWebEnv, type WebEnv } from "@/lib/env";
import {
  GithubTriggerApiError,
  GithubTriggerConfigError,
  triggerPublishClipWorkflow,
  triggerRerenderClipWorkflow,
} from "@/lib/github";
import { deleteR2Object } from "@/lib/r2";
import { computeSubtitleEditDiff } from "@/lib/subtitle-learning";
import {
  createSupabaseWebRepository,
  NotFoundError,
  type WebRepository,
} from "@/lib/supabase";
import {
  PUBLISH_PLATFORMS,
  type ClipItem,
  type ClipUpdatePatch,
  type ClipValidationStatus,
  type PublishPlatform,
  type SubtitleSegment,
  type SubtitleWord,
  type TikTokPostSettings,
} from "@/lib/types";
import {
  TIKTOK_BRANDED_PRIVATE_TOOLTIP,
  isTikTokPrivacyLevel,
} from "@/lib/tiktok";

export interface ClipRouteContext {
  params: Promise<{ id: string }>;
}

export interface ClipActionHandlersDeps {
  repo?: WebRepository;
  env?: WebEnv;
  fetchImpl?: typeof fetch;
  triggerPublishWorkflow?: typeof triggerPublishClipWorkflow;
  triggerRerenderWorkflow?: typeof triggerRerenderClipWorkflow;
  deleteR2ObjectFn?: typeof deleteR2Object;
  now?: () => Date;
}

const ACTIONABLE_CLIP_STATUSES: ReadonlySet<ClipValidationStatus> = new Set([
  "PENDING_REVIEW",
  "PARTIAL_FAILED",
]);

const YT_TITLE_MAX_LENGTH = 100;
const RETRIM_MIN_DURATION_SEC = 5;
const RETRIM_MAX_DURATION_SEC = 90;

interface ParsedRetrimBody {
  startTime: number;
  endTime: number;
}

function parseRetrimPayload(
  rawText: string,
): { ok: true; data: ParsedRetrimBody } | { ok: false; error: string } {
  if (rawText.trim().length === 0) {
    return { ok: false, error: "Payload startTime dan endTime wajib diisi." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "Payload JSON tidak valid." };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Payload JSON harus berupa objek." };
  }

  const record = parsed as Record<string, unknown>;
  const startTime = Number(record.startTime);
  const endTime = Number(record.endTime);

  if (!Number.isFinite(startTime) || startTime < 0) {
    return { ok: false, error: "startTime harus berupa angka >= 0." };
  }
  if (!Number.isFinite(endTime) || endTime <= startTime) {
    return { ok: false, error: "endTime harus lebih besar dari startTime." };
  }

  const duration = endTime - startTime;
  if (duration < RETRIM_MIN_DURATION_SEC || duration > RETRIM_MAX_DURATION_SEC) {
    return {
      ok: false,
      error: `Durasi klip Re-Trim harus antara ${RETRIM_MIN_DURATION_SEC} hingga ${RETRIM_MAX_DURATION_SEC} detik.`,
    };
  }

  return {
    ok: true,
    data: {
      startTime: Number(startTime.toFixed(2)),
      endTime: Number(endTime.toFixed(2)),
    },
  };
}

function parseSubtitlePayload(
  rawText: string,
): { ok: true; segments: SubtitleSegment[] } | { ok: false; error: string } {
  if (rawText.trim().length === 0) {
    return { ok: false, error: "Payload subtitleSegments wajib diisi." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "Payload JSON tidak valid." };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Payload JSON harus berupa objek." };
  }

  const rawSegments = (parsed as Record<string, unknown>).subtitleSegments;
  if (!Array.isArray(rawSegments) || rawSegments.length === 0) {
    return { ok: false, error: "subtitleSegments harus berupa array non-kosong." };
  }

  const segments: SubtitleSegment[] = [];
  for (const item of rawSegments) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: "Setiap segmen subtitle harus berupa objek." };
    }
    const seg = item as Record<string, unknown>;
    const segStart = Number(seg.start);
    const segEnd = Number(seg.end);
    if (!Number.isFinite(segStart) || segStart < 0 || !Number.isFinite(segEnd) || segEnd <= segStart) {
      return { ok: false, error: "Timestamp segmen subtitle tidak valid." };
    }
    if (!Array.isArray(seg.words) || seg.words.length === 0) {
      return { ok: false, error: "Setiap segmen subtitle wajib memiliki daftar kata." };
    }
    const words: SubtitleWord[] = [];
    for (const w of seg.words) {
      if (!w || typeof w !== "object" || Array.isArray(w)) {
        return { ok: false, error: "Format kata subtitle tidak valid." };
      }
      const wordObj = w as Record<string, unknown>;
      const wordText = typeof wordObj.word === "string" ? wordObj.word.trim() : "";
      const wStart = Number(wordObj.start);
      const wEnd = Number(wordObj.end);
      if (!wordText || !Number.isFinite(wStart) || wStart < 0 || !Number.isFinite(wEnd) || wEnd <= wStart) {
        return { ok: false, error: "Kata atau timestamp kata subtitle tidak valid." };
      }
      words.push({
        word: wordText,
        start: Number(wStart.toFixed(3)),
        end: Number(wEnd.toFixed(3)),
      });
    }
    segments.push({
      start: Number(segStart.toFixed(3)),
      end: Number(segEnd.toFixed(3)),
      words,
    });
  }

  return { ok: true, segments };
}

interface ParsedApproveBody {
  ytTitle?: string | null;
  ytDescription?: string | null;
  tiktokCaption?: string | null;
  igCaption?: string | null;
  targetPlatforms?: PublishPlatform[];
  scheduledAt?: string | null;
  tiktokPostSettings?: TikTokPostSettings | null;
}

function isPublishPlatform(value: string): value is PublishPlatform {
  return (PUBLISH_PLATFORMS as readonly string[]).includes(value);
}

function parseOptionalTextField(
  record: Record<string, unknown>,
  field: string,
): { ok: true; provided: boolean; value: string | null } | { ok: false; error: string } {
  if (!(field in record) || record[field] === undefined) {
    return { ok: true, provided: false, value: null };
  }
  const raw = record[field];
  if (raw === null) {
    return { ok: true, provided: true, value: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: `Field ${field} harus berupa string atau null.` };
  }
  const trimmed = raw.trim();
  return { ok: true, provided: true, value: trimmed.length > 0 ? trimmed : null };
}

function parseApprovePayload(
  rawText: string,
  nowDate: Date = new Date(),
): { ok: true; data: ParsedApproveBody } | { ok: false; error: string } {
  if (rawText.trim().length === 0) {
    return { ok: true, data: {} };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "Payload JSON tidak valid." };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Payload JSON harus berupa objek." };
  }

  const record = parsed as Record<string, unknown>;
  const data: ParsedApproveBody = {};

  const ytTitleRes = parseOptionalTextField(record, "ytTitle");
  if (!ytTitleRes.ok) return ytTitleRes;
  if (ytTitleRes.provided) {
    if (ytTitleRes.value && ytTitleRes.value.length > YT_TITLE_MAX_LENGTH) {
      return {
        ok: false,
        error: `Judul YouTube Shorts maksimal ${YT_TITLE_MAX_LENGTH} karakter.`,
      };
    }
    data.ytTitle = ytTitleRes.value;
  }

  const ytDescRes = parseOptionalTextField(record, "ytDescription");
  if (!ytDescRes.ok) return ytDescRes;
  if (ytDescRes.provided) data.ytDescription = ytDescRes.value;

  const tiktokRes = parseOptionalTextField(record, "tiktokCaption");
  if (!tiktokRes.ok) return tiktokRes;
  if (tiktokRes.provided) data.tiktokCaption = tiktokRes.value;

  const igRes = parseOptionalTextField(record, "igCaption");
  if (!igRes.ok) return igRes;
  if (igRes.provided) data.igCaption = igRes.value;

  if ("targetPlatforms" in record && record.targetPlatforms !== undefined) {
    if (!Array.isArray(record.targetPlatforms)) {
      return { ok: false, error: "Field targetPlatforms harus berupa array." };
    }
    const normalized: PublishPlatform[] = [];
    for (const item of record.targetPlatforms) {
      if (typeof item !== "string") {
        return { ok: false, error: "Setiap target platform harus berupa string." };
      }
      const lower = item.trim().toLowerCase();
      if (!isPublishPlatform(lower)) {
        return {
          ok: false,
          error: `Target platform tidak dikenal: ${item}. Gunakan youtube, tiktok, atau instagram.`,
        };
      }
      if (!normalized.includes(lower)) {
        normalized.push(lower);
      }
    }
    if (normalized.length === 0) {
      return { ok: false, error: "Pilih minimal satu platform tujuan publikasi." };
    }
    data.targetPlatforms = normalized;
  }

  if ("scheduledAt" in record && record.scheduledAt !== undefined) {
    const rawSched = record.scheduledAt;
    if (rawSched === null || (typeof rawSched === "string" && rawSched.trim() === "")) {
      data.scheduledAt = null;
    } else if (typeof rawSched !== "string") {
      return {
        ok: false,
        error: "Field scheduledAt harus berupa string ISO timestamp atau null.",
      };
    } else {
      const parsedMs = Date.parse(rawSched);
      if (Number.isNaN(parsedMs)) {
        return { ok: false, error: "Format scheduledAt tidak valid." };
      }
      if (parsedMs <= nowDate.getTime() + 60_000) {
        return {
          ok: false,
          error: "Waktu jadwal publikasi harus minimal 1 menit di masa depan.",
        };
      }
      data.scheduledAt = new Date(parsedMs).toISOString();
    }
  }

  if ("tiktokPostSettings" in record && record.tiktokPostSettings !== undefined) {
    const rawSettings = record.tiktokPostSettings;
    if (rawSettings === null) {
      data.tiktokPostSettings = null;
    } else if (typeof rawSettings !== "object" || Array.isArray(rawSettings)) {
      return {
        ok: false,
        error: "Field tiktokPostSettings harus berupa objek.",
      };
    } else {
      const s = rawSettings as Record<string, unknown>;
      const privacyRaw =
        typeof s.privacy_level === "string"
          ? s.privacy_level.trim().toUpperCase()
          : "";
      if (!privacyRaw || !isTikTokPrivacyLevel(privacyRaw)) {
        return {
          ok: false,
          error: "Privacy level TikTok wajib dipilih dari opsi yang valid.",
        };
      }
      const brandContent = Boolean(s.brand_content_toggle);
      const brandOrganic = Boolean(s.brand_organic_toggle);
      if (brandContent && privacyRaw === "SELF_ONLY") {
        return {
          ok: false,
          error: TIKTOK_BRANDED_PRIVATE_TOOLTIP,
        };
      }
      const consentAt =
        typeof s.consent_accepted_at === "string" &&
        s.consent_accepted_at.trim().length > 0
          ? s.consent_accepted_at.trim()
          : nowDate.toISOString();
      data.tiktokPostSettings = {
        privacy_level: privacyRaw,
        disable_comment:
          typeof s.disable_comment === "boolean" ? s.disable_comment : true,
        disable_duet:
          typeof s.disable_duet === "boolean" ? s.disable_duet : true,
        disable_stitch:
          typeof s.disable_stitch === "boolean" ? s.disable_stitch : true,
        brand_organic_toggle: brandOrganic,
        brand_content_toggle: brandContent,
        creator_nickname:
          typeof s.creator_nickname === "string" ? s.creator_nickname : null,
        creator_username:
          typeof s.creator_username === "string" ? s.creator_username : null,
        consent_accepted_at: consentAt,
        consent_policy_version: brandContent
          ? "branded_and_music"
          : "music_only",
      };
    }
  }

  return { ok: true, data };
}

function getAlreadyPublishedPlatforms(clip: ClipItem): PublishPlatform[] {
  const results = clip.publish_results ?? {};
  const published: PublishPlatform[] = [];
  for (const platform of PUBLISH_PLATFORMS) {
    const entry = results[platform];
    if (
      entry &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      String((entry as { status?: unknown }).status ?? "").toUpperCase() ===
        "PUBLISHED"
    ) {
      published.push(platform);
    }
  }
  return published;
}

function resolveFinalTargetPlatforms(
  clip: ClipItem,
  requested?: PublishPlatform[],
): PublishPlatform[] {
  const alreadyPublished = getAlreadyPublishedPlatforms(clip);
  const existingValid = clip.target_platforms
    .map((p) => p.trim().toLowerCase())
    .filter(isPublishPlatform);
  const base =
    requested ??
    (existingValid.length > 0 ? existingValid : [...PUBLISH_PLATFORMS]);

  const merged: PublishPlatform[] = [...alreadyPublished];
  for (const platform of base) {
    if (!merged.includes(platform)) {
      merged.push(platform);
    }
  }
  return merged;
}

function hasR2DeleteConfig(envCfg: WebEnv): boolean {
  return Boolean(
    envCfg.r2AccountId &&
      envCfg.r2AccessKeyId &&
      envCfg.r2SecretAccessKey &&
      envCfg.r2BucketName,
  );
}

export function createClipActionHandlers(deps?: ClipActionHandlersDeps) {
  function getEnv(): WebEnv {
    return deps?.env ?? getWebEnv();
  }

  function resolveRepository(envCfg: WebEnv): WebRepository | null {
    if (deps?.repo) {
      return deps.repo;
    }
    if (!envCfg.hasSupabase) {
      return null;
    }
    return createSupabaseWebRepository(envCfg);
  }

  async function handleApprove(
    req: NextRequest,
    context: ClipRouteContext,
  ): Promise<NextResponse> {
    const envCfg = getEnv();
    const repo = resolveRepository(envCfg);
    if (!repo) {
      return NextResponse.json(
        { error: "Supabase belum dikonfigurasi." },
        { status: 503 },
      );
    }

    const params = await context.params;
    const clipId = typeof params?.id === "string" ? params.id.trim() : "";
    if (!clipId) {
      return NextResponse.json(
        { error: "ID klip wajib diisi." },
        { status: 400 },
      );
    }

    const nowDate = deps?.now ? deps.now() : new Date();
    const rawBody = await req.text();
    const parsedBody = parseApprovePayload(rawBody, nowDate);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: 400 });
    }

    try {
      const clip = await repo.getClip(clipId);
      if (!clip) {
        return NextResponse.json(
          { error: "Klip tidak ditemukan." },
          { status: 404 },
        );
      }

      if (!ACTIONABLE_CLIP_STATUSES.has(clip.validation_status)) {
        return NextResponse.json(
          {
            error: `Klip dengan status ${clip.validation_status} tidak dapat disetujui atau diterbitkan ulang.`,
          },
          { status: 409 },
        );
      }

      const finalPlatforms = resolveFinalTargetPlatforms(
        clip,
        parsedBody.data.targetPlatforms,
      );

      const effectiveScheduledAt =
        "scheduledAt" in parsedBody.data
          ? (parsedBody.data.scheduledAt ?? null)
          : clip.scheduled_at;
      const hasFutureSchedule = Boolean(
        effectiveScheduledAt && Date.parse(effectiveScheduledAt) > nowDate.getTime(),
      );
      const needsImmediateDispatch =
        !hasFutureSchedule || finalPlatforms.includes("youtube");

      if (
        needsImmediateDispatch &&
        (!envCfg.hasGithub ||
          !envCfg.githubPat ||
          !envCfg.githubOwner ||
          !envCfg.githubRepo)
      ) {
        return NextResponse.json(
          {
            error:
              "Integrasi GitHub Actions belum dikonfigurasi (GITHUB_PAT / GITHUB_OWNER / GITHUB_REPO).",
          },
          { status: 503 },
        );
      }

      const patch: ClipUpdatePatch = {
        target_platforms: finalPlatforms,
        validation_status: "PUBLISHING",
        validated_at: clip.validated_at ?? nowDate.toISOString(),
      };
      if ("scheduledAt" in parsedBody.data) {
        patch.scheduled_at = parsedBody.data.scheduledAt ?? null;
      }
      if ("ytTitle" in parsedBody.data) patch.yt_title = parsedBody.data.ytTitle;
      if ("ytDescription" in parsedBody.data) {
        patch.yt_description = parsedBody.data.ytDescription;
      }
      if ("tiktokCaption" in parsedBody.data) {
        patch.tiktok_caption = parsedBody.data.tiktokCaption;
      }
      if ("igCaption" in parsedBody.data) {
        patch.ig_caption = parsedBody.data.igCaption;
      }
      if ("tiktokPostSettings" in parsedBody.data) {
        patch.tiktok_post_settings = parsedBody.data.tiktokPostSettings ?? null;
      }

      if (!needsImmediateDispatch && effectiveScheduledAt) {
        const nextResults: Record<string, unknown> = {
          ...(clip.publish_results ?? {}),
        };
        const nowIso = nowDate.toISOString();
        for (const platform of finalPlatforms) {
          const existing = nextResults[platform];
          const existingStatus =
            existing && typeof existing === "object" && !Array.isArray(existing)
              ? String((existing as { status?: unknown }).status ?? "").toUpperCase()
              : "";
          if (existingStatus !== "PUBLISHED") {
            nextResults[platform] = {
              status: "SCHEDULED",
              external_id: null,
              url: null,
              error: null,
              scheduled_for: effectiveScheduledAt,
              updated_at: nowIso,
            };
          }
        }
        patch.publish_results = nextResults;

        const scheduledClip = await repo.updateClip(clipId, patch);
        return NextResponse.json(
          {
            ok: true,
            message: "Klip dijadwalkan untuk publikasi otomatis oleh worker.",
            item: scheduledClip,
          },
          { status: 200 },
        );
      }

      const updatedClip = await repo.updateClip(clipId, patch);
      const triggerFn =
        deps?.triggerPublishWorkflow ?? triggerPublishClipWorkflow;

      try {
        const triggerResult = await triggerFn({
          clipId,
          env: envCfg,
          fetchImpl: deps?.fetchImpl,
        });

        return NextResponse.json(
          {
            ok: true,
            message: triggerResult.message,
            item: updatedClip,
          },
          { status: 200 },
        );
      } catch (triggerErr) {
        // Rollback validation_status while keeping user's edited copywriting intact
        try {
          await repo.updateClip(clipId, {
            validation_status: clip.validation_status,
          });
        } catch {
          // Best-effort rollback
        }
        throw triggerErr;
      }
    } catch (err) {
      if (err instanceof NotFoundError) {
        return NextResponse.json({ error: err.message }, { status: 404 });
      }
      if (err instanceof GithubTriggerConfigError) {
        return NextResponse.json({ error: err.message }, { status: 503 });
      }
      if (err instanceof GithubTriggerApiError) {
        return NextResponse.json(
          { error: err.message, upstreamStatus: err.status },
          { status: 502 },
        );
      }
      const message =
        err instanceof Error
          ? err.message
          : "Gagal memproses persetujuan dan publikasi klip.";
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }

  async function handleReject(
    _req: NextRequest,
    context: ClipRouteContext,
  ): Promise<NextResponse> {
    const envCfg = getEnv();
    const repo = resolveRepository(envCfg);
    if (!repo) {
      return NextResponse.json(
        { error: "Supabase belum dikonfigurasi." },
        { status: 503 },
      );
    }

    const params = await context.params;
    const clipId = typeof params?.id === "string" ? params.id.trim() : "";
    if (!clipId) {
      return NextResponse.json(
        { error: "ID klip wajib diisi." },
        { status: 400 },
      );
    }

    try {
      const clip = await repo.getClip(clipId);
      if (!clip) {
        return NextResponse.json(
          { error: "Klip tidak ditemukan." },
          { status: 404 },
        );
      }

      if (!ACTIONABLE_CLIP_STATUSES.has(clip.validation_status)) {
        return NextResponse.json(
          {
            error: `Klip dengan status ${clip.validation_status} tidak dapat ditolak.`,
          },
          { status: 409 },
        );
      }

      const r2Key = clip.r2_object_key.trim();
      const cleanR2Key =
        typeof clip.clean_r2_object_key === "string"
          ? clip.clean_r2_object_key.trim()
          : "";
      if (r2Key.length > 0 || cleanR2Key.length > 0) {
        if (!hasR2DeleteConfig(envCfg)) {
          return NextResponse.json(
            {
              error:
                "Konfigurasi Cloudflare R2 belum lengkap untuk menghapus file video.",
            },
            { status: 503 },
          );
        }

        const deleteFn = deps?.deleteR2ObjectFn ?? deleteR2Object;
        if (r2Key.length > 0) {
          try {
            await deleteFn(r2Key, { env: envCfg });
          } catch (r2Err) {
            const detail =
              r2Err instanceof Error ? r2Err.message : String(r2Err);
            return NextResponse.json(
              {
                error: `Gagal menghapus file video di Cloudflare R2: ${detail}`,
              },
              { status: 502 },
            );
          }
        }
        if (cleanR2Key.length > 0 && cleanR2Key !== r2Key) {
          try {
            await deleteFn(cleanR2Key, { env: envCfg });
          } catch {
            // Best-effort cleanup for clean clip
          }
        }
      }

      const rejectedClip = await repo.updateClip(clipId, {
        validation_status: "REJECTED",
        validated_at: new Date().toISOString(),
      });

      return NextResponse.json(
        {
          ok: true,
          item: rejectedClip,
        },
        { status: 200 },
      );
    } catch (err) {
      if (err instanceof NotFoundError) {
        return NextResponse.json({ error: err.message }, { status: 404 });
      }
      const message =
        err instanceof Error ? err.message : "Gagal menolak klip.";
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }

  async function handleRetrim(
    req: NextRequest,
    context: ClipRouteContext,
  ): Promise<NextResponse> {
    const envCfg = getEnv();
    const repo = resolveRepository(envCfg);
    if (!repo) {
      return NextResponse.json(
        { error: "Supabase belum dikonfigurasi." },
        { status: 503 },
      );
    }

    const params = await context.params;
    const clipId = typeof params?.id === "string" ? params.id.trim() : "";
    if (!clipId) {
      return NextResponse.json(
        { error: "ID klip wajib diisi." },
        { status: 400 },
      );
    }

    const rawBody = await req.text();
    const parsedBody = parseRetrimPayload(rawBody);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: 400 });
    }

    try {
      const clip = await repo.getClip(clipId);
      if (!clip) {
        return NextResponse.json(
          { error: "Klip tidak ditemukan." },
          { status: 404 },
        );
      }

      if (!ACTIONABLE_CLIP_STATUSES.has(clip.validation_status)) {
        return NextResponse.json(
          {
            error: `Klip dengan status ${clip.validation_status} tidak dapat di-Re-Trim.`,
          },
          { status: 409 },
        );
      }

      if (
        !envCfg.hasGithub ||
        !envCfg.githubPat ||
        !envCfg.githubOwner ||
        !envCfg.githubRepo
      ) {
        return NextResponse.json(
          {
            error:
              "Integrasi GitHub Actions belum dikonfigurasi (GITHUB_PAT / GITHUB_OWNER / GITHUB_REPO).",
          },
          { status: 503 },
        );
      }

      const updatedClip = await repo.updateClip(clipId, {
        start_time: parsedBody.data.startTime,
        end_time: parsedBody.data.endTime,
      });

      const triggerFn =
        deps?.triggerRerenderWorkflow ?? triggerRerenderClipWorkflow;

      try {
        const triggerResult = await triggerFn({
          clipId,
          mode: "full",
          prevStartTime: clip.start_time,
          env: envCfg,
          fetchImpl: deps?.fetchImpl,
        });

        return NextResponse.json(
          {
            ok: true,
            message: triggerResult.message,
            item: updatedClip,
          },
          { status: 200 },
        );
      } catch (triggerErr) {
        try {
          await repo.updateClip(clipId, {
            start_time: clip.start_time,
            end_time: clip.end_time,
          });
        } catch {
          // Best-effort rollback
        }
        throw triggerErr;
      }
    } catch (err) {
      if (err instanceof NotFoundError) {
        return NextResponse.json({ error: err.message }, { status: 404 });
      }
      if (err instanceof GithubTriggerConfigError) {
        return NextResponse.json({ error: err.message }, { status: 503 });
      }
      if (err instanceof GithubTriggerApiError) {
        return NextResponse.json(
          { error: err.message, upstreamStatus: err.status },
          { status: 502 },
        );
      }
      const message =
        err instanceof Error ? err.message : "Gagal memproses Re-Trim klip.";
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }

  async function handleRerenderSubtitle(
    req: NextRequest,
    context: ClipRouteContext,
  ): Promise<NextResponse> {
    const envCfg = getEnv();
    const repo = resolveRepository(envCfg);
    if (!repo) {
      return NextResponse.json(
        { error: "Supabase belum dikonfigurasi." },
        { status: 503 },
      );
    }

    const params = await context.params;
    const clipId = typeof params?.id === "string" ? params.id.trim() : "";
    if (!clipId) {
      return NextResponse.json(
        { error: "ID klip wajib diisi." },
        { status: 400 },
      );
    }

    const rawBody = await req.text();
    const parsedBody = parseSubtitlePayload(rawBody);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: 400 });
    }

    try {
      const clip = await repo.getClip(clipId);
      if (!clip) {
        return NextResponse.json(
          { error: "Klip tidak ditemukan." },
          { status: 404 },
        );
      }

      if (!ACTIONABLE_CLIP_STATUSES.has(clip.validation_status)) {
        return NextResponse.json(
          {
            error: `Subtitle klip dengan status ${clip.validation_status} tidak dapat diubah.`,
          },
          { status: 409 },
        );
      }

      if (
        !envCfg.hasGithub ||
        !envCfg.githubPat ||
        !envCfg.githubOwner ||
        !envCfg.githubRepo
      ) {
        return NextResponse.json(
          {
            error:
              "Integrasi GitHub Actions belum dikonfigurasi (GITHUB_PAT / GITHUB_OWNER / GITHUB_REPO).",
          },
          { status: 503 },
        );
      }

      const editDiff = computeSubtitleEditDiff(
        clip.subtitle_segments ?? [],
        parsedBody.segments,
      );
      const nextEditCount =
        Number(clip.subtitle_edit_count ?? 0) +
        (editDiff.replacements.length > 0 ? editDiff.replacements.length : 0);

      const updatedClip = await repo.updateClip(clipId, {
        subtitle_segments: parsedBody.segments,
        ...(editDiff.replacements.length > 0
          ? { subtitle_edit_count: nextEditCount }
          : {}),
      });

      if (
        editDiff.replacements.length > 0 &&
        typeof repo.recordSubtitleEditLearning === "function"
      ) {
        try {
          await repo.recordSubtitleEditLearning({
            clipId,
            channelId: clip.video_queue?.channel_id ?? null,
            beforeText: editDiff.beforeText,
            afterText: editDiff.afterText,
            replacements: editDiff.replacements,
            autoApplyThreshold: 2,
          });
        } catch {
          // Best-effort: learning capture must never block subtitle rerendering
        }
      }

      const triggerFn =
        deps?.triggerRerenderWorkflow ?? triggerRerenderClipWorkflow;

      try {
        const triggerResult = await triggerFn({
          clipId,
          mode: "subtitle_only",
          env: envCfg,
          fetchImpl: deps?.fetchImpl,
        });

        return NextResponse.json(
          {
            ok: true,
            message: triggerResult.message,
            item: updatedClip,
          },
          { status: 200 },
        );
      } catch (triggerErr) {
        try {
          await repo.updateClip(clipId, {
            subtitle_segments: clip.subtitle_segments ?? [],
          });
        } catch {
          // Best-effort rollback
        }
        throw triggerErr;
      }
    } catch (err) {
      if (err instanceof NotFoundError) {
        return NextResponse.json({ error: err.message }, { status: 404 });
      }
      if (err instanceof GithubTriggerConfigError) {
        return NextResponse.json({ error: err.message }, { status: 503 });
      }
      if (err instanceof GithubTriggerApiError) {
        return NextResponse.json(
          { error: err.message, upstreamStatus: err.status },
          { status: 502 },
        );
      }
      const message =
        err instanceof Error
          ? err.message
          : "Gagal memproses rerender subtitle klip.";
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }

  return {
    approve: handleApprove,
    reject: handleReject,
    retrim: handleRetrim,
    subtitle: handleRerenderSubtitle,
  };
}
