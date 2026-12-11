import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ClipItem, ClipValidationStatus } from "@/lib/types";
import { getWebEnv } from "@/lib/env";
import { SupabaseWebRepository } from "@/lib/supabase";
import { createClipsHandlers } from "@/lib/handlers/clips";

type RawClipRow = Omit<ClipItem, "video_queue"> & {
  video_queue?:
    | { title: string | null; youtube_url: string; youtube_video_id: string }
    | Array<{ title: string | null; youtube_url: string; youtube_video_id: string }>
    | null;
};

function createFakeClipsSupabaseClient(initialClips: RawClipRow[]) {
  const rows = initialClips.map((c) => ({ ...c }));

  class FakeClipsQuery implements PromiseLike<{ data: unknown; error: unknown }> {
    private filters: Array<(row: RawClipRow) => boolean> = [];
    private orders: Array<{ column: keyof RawClipRow; ascending: boolean }> = [];
    public lastSelectedColumns = "";

    select(columns = "*") {
      this.lastSelectedColumns = columns;
      return this;
    }

    eq(column: string, value: unknown) {
      const key = column as keyof RawClipRow;
      this.filters.push((row) => row[key] === value);
      return this;
    }

    in(column: string, values: unknown[]) {
      const key = column as keyof RawClipRow;
      const allowed = new Set(values);
      this.filters.push((row) => allowed.has(row[key]));
      return this;
    }

    limit(_count: number) {
      return this;
    }

    order(column: string, options?: { ascending?: boolean }) {
      this.orders.push({
        column: column as keyof RawClipRow,
        ascending: options?.ascending ?? true,
      });
      return this;
    }

    private pendingPatch: Record<string, unknown> | null = null;

    update(patch: Record<string, unknown>) {
      this.pendingPatch = patch;
      return this;
    }

    private execute(): { data: unknown; error: unknown } {
      if (this.pendingPatch) {
        const updated: RawClipRow[] = [];
        for (let i = 0; i < rows.length; i += 1) {
          if (this.filters.every((fn) => fn(rows[i]))) {
            rows[i] = { ...rows[i], ...this.pendingPatch };
            updated.push({ ...rows[i] });
          }
        }
        return { data: updated, error: null };
      }

      const result = rows
        .filter((row) => this.filters.every((fn) => fn(row)))
        .map((row) => ({ ...row }));

      if (this.orders.length > 0) {
        result.sort((a, b) => {
          for (const { column, ascending } of this.orders) {
            const av = a[column];
            const bv = b[column];
            if (av === bv) continue;
            if (av == null) return ascending ? -1 : 1;
            if (bv == null) return ascending ? 1 : -1;
            const cmp = av < bv ? -1 : 1;
            return ascending ? cmp : -cmp;
          }
          return 0;
        });
      }

      return { data: result, error: null };
    }

    then<TResult1 = { data: unknown; error: unknown }, TResult2 = never>(
      onfulfilled?:
        | ((value: { data: unknown; error: unknown }) => TResult1 | PromiseLike<TResult1>)
        | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): Promise<TResult1 | TResult2> {
      return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
    }
  }

  let lastQuery: FakeClipsQuery | null = null;
  const client = {
    from(table: string) {
      if (table !== "clips") {
        throw new Error(`Unexpected table in clips test: ${table}`);
      }
      lastQuery = new FakeClipsQuery();
      return lastQuery;
    },
  } as unknown as SupabaseClient;

  return {
    client,
    getLastSelectedColumns: () => lastQuery?.lastSelectedColumns ?? "",
  };
}

function makeRawClip(
  overrides: Partial<RawClipRow> & {
    id: string;
    validation_status: ClipValidationStatus;
    created_at: string;
  },
): RawClipRow {
  return {
    id: overrides.id,
    queue_id: overrides.queue_id ?? "vq-1",
    start_time: overrides.start_time ?? 10,
    end_time: overrides.end_time ?? 45,
    r2_object_key: overrides.r2_object_key ?? `clips/${overrides.id}.mp4`,
    video_url: overrides.video_url ?? `https://cdn.example.com/clips/${overrides.id}.mp4`,
    hook_text: overrides.hook_text ?? "Hook seru!",
    yt_title: overrides.yt_title ?? "Judul YT Shorts",
    yt_description: overrides.yt_description ?? "Deskripsi YT",
    tiktok_caption: overrides.tiktok_caption ?? "Caption TikTok",
    ig_caption: overrides.ig_caption ?? "Caption IG",
    validation_status: overrides.validation_status,
    target_platforms: overrides.target_platforms ?? ["youtube", "tiktok", "instagram"],
    publish_results: overrides.publish_results ?? {},
    scheduled_at: overrides.scheduled_at ?? null,
    validated_at: overrides.validated_at ?? null,
    views_count: overrides.views_count ?? 0,
    likes_count: overrides.likes_count ?? 0,
    comments_count: overrides.comments_count ?? 0,
    last_synced_at: overrides.last_synced_at ?? null,
    created_at: overrides.created_at,
    video_queue:
      "video_queue" in overrides
        ? overrides.video_queue
        : {
            title: "Podcast #1",
            youtube_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            youtube_video_id: "dQw4w9WgXcQ",
          },
  };
}

describe("Clips API & SupabaseWebRepository.listClips (/api/clips)", () => {
  const sampleClips: RawClipRow[] = [
    makeRawClip({
      id: "clip-older",
      validation_status: "PUBLISHED",
      created_at: "2026-12-07T07:00:00.000Z",
      // Simulate PostgREST returning a single-element array for joined relation
      video_queue: [
        {
          title: "Array Relation Source",
          youtube_url: "https://www.youtube.com/watch?v=arrayVid123",
          youtube_video_id: "arrayVid123",
        },
      ],
    }),
    makeRawClip({
      id: "clip-newest",
      validation_status: "PENDING_REVIEW",
      created_at: "2026-12-07T10:00:00.000Z",
      video_queue: {
        title: "Object Relation Source",
        youtube_url: "https://www.youtube.com/watch?v=objVid45678",
        youtube_video_id: "objVid45678",
      },
    }),
    makeRawClip({
      id: "clip-middle",
      validation_status: "PENDING_REVIEW",
      created_at: "2026-12-07T08:30:00.000Z",
      video_queue: null,
    }),
  ];

  it("returns 503 when Supabase environment variables are missing", async () => {
    const unconfiguredEnv = getWebEnv({ NODE_ENV: "test" } as unknown as NodeJS.ProcessEnv);
    const handlers = createClipsHandlers({ env: unconfiguredEnv });

    const res = await handlers.GET(new NextRequest("http://localhost:3000/api/clips"));
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      error: "Supabase belum dikonfigurasi.",
    });
  });

  it("GET /api/clips returns { items } sorted newest first and normalizes PostgREST video_queue join", async () => {
    const { client, getLastSelectedColumns } = createFakeClipsSupabaseClient(sampleClips);
    const repo = new SupabaseWebRepository(client);
    const handlers = createClipsHandlers({ repo });

    const res = await handlers.GET(new NextRequest("http://localhost:3000/api/clips"));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(getLastSelectedColumns()).toBe(
      "*, video_queue(title, youtube_url, youtube_video_id)",
    );
    expect(body.items.map((c: ClipItem) => c.id)).toEqual([
      "clip-newest",
      "clip-middle",
      "clip-older",
    ]);

    // Normalized object relation
    expect(body.items[0].video_queue).toEqual({
      title: "Object Relation Source",
      youtube_url: "https://www.youtube.com/watch?v=objVid45678",
      youtube_video_id: "objVid45678",
    });
    // Null relation preserved as null
    expect(body.items[1].video_queue).toBeNull();
    // Normalized single-element array relation into plain object
    expect(body.items[2].video_queue).toEqual({
      title: "Array Relation Source",
      youtube_url: "https://www.youtube.com/watch?v=arrayVid123",
      youtube_video_id: "arrayVid123",
    });
  });

  it("GET /api/clips?status=PENDING_REVIEW filters clips by validation_status", async () => {
    const { client } = createFakeClipsSupabaseClient(sampleClips);
    const repo = new SupabaseWebRepository(client);
    const handlers = createClipsHandlers({ repo });

    const res = await handlers.GET(
      new NextRequest("http://localhost:3000/api/clips?status=PENDING_REVIEW"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.items.map((c: ClipItem) => c.id)).toEqual([
      "clip-newest",
      "clip-middle",
    ]);
    expect(
      body.items.every((c: ClipItem) => c.validation_status === "PENDING_REVIEW"),
    ).toBe(true);
  });

  it("GET /api/clips?status=INVALID_STATUS returns 400 Bad Request", async () => {
    const { client } = createFakeClipsSupabaseClient(sampleClips);
    const repo = new SupabaseWebRepository(client);
    const handlers = createClipsHandlers({ repo });

    const res = await handlers.GET(
      new NextRequest("http://localhost:3000/api/clips?status=INVALID_STATUS"),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBeTruthy();
  });

  it("SupabaseWebRepository supports multi-status listClips, getClip, and updateClip", async () => {
    const { client } = createFakeClipsSupabaseClient([
      ...sampleClips,
      makeRawClip({
        id: "clip-partial",
        validation_status: "PARTIAL_FAILED",
        created_at: "2026-12-07T09:15:00.000Z",
      }),
    ]);
    const repo = new SupabaseWebRepository(client);

    const reviewable = await repo.listClips([
      "PENDING_REVIEW",
      "PUBLISHING",
      "PARTIAL_FAILED",
    ]);
    expect(reviewable.map((c) => c.id)).toEqual([
      "clip-newest",
      "clip-partial",
      "clip-middle",
    ]);

    const fetched = await repo.getClip("clip-partial");
    expect(fetched?.id).toBe("clip-partial");
    await expect(repo.getClip("does-not-exist")).resolves.toBeNull();

    const updated = await repo.updateClip("clip-partial", {
      yt_title: "Judul Diperbarui",
      validation_status: "PUBLISHING",
    });
    expect(updated.yt_title).toBe("Judul Diperbarui");
    expect(updated.validation_status).toBe("PUBLISHING");
  });
});
