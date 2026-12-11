import { NextRequest, NextResponse } from "next/server";
import { getWebEnv, type WebEnv } from "@/lib/env";
import {
  DuplicateVideoError,
  NotFoundError,
  QueueConflictError,
  createSupabaseWebRepository,
  summarizeQueue,
  type QueueReorderDirection,
  type WebRepository,
} from "@/lib/supabase";
import {
  InvalidYoutubeUrlError,
  fetchYoutubeOembedTitle,
  normalizeYoutubeUrl,
} from "@/lib/youtube";

export interface QueueHandlersDeps {
  repo?: WebRepository;
  env?: WebEnv;
  fetchTitle?: (canonicalUrl: string) => Promise<string | null>;
}

const SUPABASE_UNCONFIGURED_RESPONSE = () =>
  NextResponse.json(
    { error: "Supabase belum dikonfigurasi." },
    { status: 503 },
  );

export function createQueueHandlers(deps?: QueueHandlersDeps) {
  function resolveRepository(): WebRepository | null {
    if (deps?.repo) {
      return deps.repo;
    }
    const envCfg = deps?.env ?? getWebEnv();
    if (!envCfg.hasSupabase) {
      return null;
    }
    return createSupabaseWebRepository(envCfg);
  }

  const fetchTitle =
    deps?.fetchTitle ??
    ((canonicalUrl: string) => fetchYoutubeOembedTitle(canonicalUrl));

  async function handleGet(_req?: NextRequest): Promise<NextResponse> {
    const repo = resolveRepository();
    if (!repo) {
      return SUPABASE_UNCONFIGURED_RESPONSE();
    }

    try {
      const items = await repo.listQueue();
      const summary = summarizeQueue(items);
      return NextResponse.json({ items, summary }, { status: 200 });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Gagal memuat antrean video.";
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }

  async function handlePost(req: NextRequest): Promise<NextResponse> {
    const repo = resolveRepository();
    if (!repo) {
      return SUPABASE_UNCONFIGURED_RESPONSE();
    }

    let rawYoutubeUrl = "";
    try {
      const body: unknown = await req.json();
      if (
        body &&
        typeof body === "object" &&
        "youtubeUrl" in body &&
        typeof (body as { youtubeUrl: unknown }).youtubeUrl === "string"
      ) {
        rawYoutubeUrl = (body as { youtubeUrl: string }).youtubeUrl;
      } else {
        return NextResponse.json(
          { error: "Field youtubeUrl wajib berupa string." },
          { status: 400 },
        );
      }
    } catch {
      return NextResponse.json(
        { error: "Payload JSON tidak valid." },
        { status: 400 },
      );
    }

    let videoId: string;
    let canonicalUrl: string;
    try {
      const normalized = normalizeYoutubeUrl(rawYoutubeUrl);
      videoId = normalized.videoId;
      canonicalUrl = normalized.canonicalUrl;
    } catch (err) {
      if (err instanceof InvalidYoutubeUrlError) {
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      return NextResponse.json(
        { error: "URL YouTube tidak valid." },
        { status: 400 },
      );
    }

    try {
      const item = await repo.enqueueVideo({
        youtubeUrl: canonicalUrl,
        youtubeVideoId: videoId,
        fetchTitle,
      });
      return NextResponse.json({ item }, { status: 201 });
    } catch (err) {
      if (err instanceof DuplicateVideoError) {
        return NextResponse.json(
          {
            error: "Video sudah ada di dalam antrean.",
            existing: err.existing,
          },
          { status: 409 },
        );
      }
      const message =
        err instanceof Error
          ? err.message
          : "Gagal menambahkan video ke antrean.";
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }

  async function handlePatch(req: NextRequest): Promise<NextResponse> {
    const repo = resolveRepository();
    if (!repo) {
      return SUPABASE_UNCONFIGURED_RESPONSE();
    }

    let id = "";
    let direction: QueueReorderDirection | null = null;
    try {
      const body: unknown = await req.json();
      if (body && typeof body === "object") {
        const rawId = (body as { id?: unknown }).id;
        const rawDirection = (body as { direction?: unknown }).direction;
        if (typeof rawId === "string" && rawId.trim().length > 0) {
          id = rawId.trim();
        }
        if (rawDirection === "up" || rawDirection === "down") {
          direction = rawDirection;
        }
      }
    } catch {
      return NextResponse.json(
        { error: "Payload JSON tidak valid." },
        { status: 400 },
      );
    }

    if (!id || !direction) {
      return NextResponse.json(
        {
          error:
            "Parameter reorder tidak valid. Wajib menyertakan id dan direction ('up' | 'down').",
        },
        { status: 400 },
      );
    }

    try {
      const items = await repo.reorderQueueItem(id, direction);
      const summary = summarizeQueue(items);
      return NextResponse.json({ ok: true, items, summary }, { status: 200 });
    } catch (err) {
      if (err instanceof NotFoundError) {
        return NextResponse.json({ error: err.message }, { status: 404 });
      }
      if (err instanceof QueueConflictError) {
        return NextResponse.json({ error: err.message }, { status: 409 });
      }
      const message =
        err instanceof Error
          ? err.message
          : "Gagal mengubah urutan antrean.";
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }

  async function handleDelete(req: NextRequest): Promise<NextResponse> {
    const repo = resolveRepository();
    if (!repo) {
      return SUPABASE_UNCONFIGURED_RESPONSE();
    }

    const url = new URL(req.url);
    const id = url.searchParams.get("id")?.trim() ?? "";
    if (!id) {
      return NextResponse.json(
        { error: "Parameter query id wajib diisi." },
        { status: 400 },
      );
    }

    try {
      await repo.deleteQueueItem(id);
      return NextResponse.json({ ok: true }, { status: 200 });
    } catch (err) {
      if (err instanceof NotFoundError) {
        return NextResponse.json({ error: err.message }, { status: 404 });
      }
      if (err instanceof QueueConflictError) {
        return NextResponse.json({ error: err.message }, { status: 409 });
      }
      const message =
        err instanceof Error
          ? err.message
          : "Gagal menghapus item antrean.";
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }

  return {
    GET: handleGet,
    POST: handlePost,
    PATCH: handlePatch,
    DELETE: handleDelete,
  };
}
