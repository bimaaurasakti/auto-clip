import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { QUEUE_STATUSES, type QueueStatus, type VideoQueueItem } from "@/lib/types";
import { getWebEnv } from "@/lib/env";
import {
  DuplicateVideoError,
  NotFoundError,
  QueueConflictError,
  SupabaseWebRepository,
  createSupabaseWebRepository,
  sortQueueForDashboard,
  summarizeQueue,
} from "@/lib/supabase";
import { GET as defaultQueueGet } from "@/app/api/queue/route";
import { createQueueHandlers } from "@/lib/handlers/queue";

interface FakeDatabaseState {
  video_queue: VideoQueueItem[];
}

function createFakeSupabaseClient(initialRows: VideoQueueItem[] = []): {
  client: SupabaseClient;
  state: FakeDatabaseState;
} {
  const state: FakeDatabaseState = {
    video_queue: initialRows.map((row) => ({ ...row })),
  };
  let idCounter = initialRows.length + 1;

  class FakeVideoQueueQuery implements PromiseLike<{ data: unknown; error: unknown }> {
    private action: "select" | "insert" | "update" | "delete" = "select";
    private insertPayloads: Record<string, unknown>[] = [];
    private updatePatch: Record<string, unknown> = {};
    private filters: Array<(row: VideoQueueItem) => boolean> = [];
    private orders: Array<{ column: keyof VideoQueueItem; ascending: boolean }> = [];
    private limitCount: number | null = null;
    private singleMode: "none" | "single" | "maybeSingle" = "none";

    select(_columns = "*") {
      if (this.action === "select") {
        this.action = "select";
      }
      return this;
    }

    insert(payload: Record<string, unknown> | Record<string, unknown>[]) {
      this.action = "insert";
      this.insertPayloads = Array.isArray(payload) ? payload : [payload];
      return this;
    }

    update(patch: Record<string, unknown>) {
      this.action = "update";
      this.updatePatch = patch;
      return this;
    }

    delete() {
      this.action = "delete";
      return this;
    }

    eq(column: string, value: unknown) {
      const key = column as keyof VideoQueueItem;
      this.filters.push((row) => row[key] === value);
      return this;
    }

    in(column: string, values: unknown[]) {
      const key = column as keyof VideoQueueItem;
      const set = new Set(values);
      this.filters.push((row) => set.has(row[key]));
      return this;
    }

    order(column: string, options?: { ascending?: boolean }) {
      this.orders.push({
        column: column as keyof VideoQueueItem,
        ascending: options?.ascending ?? true,
      });
      return this;
    }

    limit(count: number) {
      this.limitCount = count;
      return this;
    }

    single() {
      this.singleMode = "single";
      return this;
    }

    maybeSingle() {
      this.singleMode = "maybeSingle";
      return this;
    }

    private execute(): { data: unknown; error: unknown } {
      if (this.action === "insert") {
        const inserted: VideoQueueItem[] = [];
        for (const raw of this.insertPayloads) {
          const videoId = String(raw.youtube_video_id ?? "");
          if (state.video_queue.some((r) => r.youtube_video_id === videoId)) {
            return {
              data: null,
              error: {
                code: "23505",
                message: "duplicate key value violates unique constraint",
              },
            };
          }
          const maxOrder = state.video_queue.reduce(
            (acc, r) => Math.max(acc, r.queue_order),
            0,
          );
          const newRow: VideoQueueItem = {
            id: typeof raw.id === "string" ? raw.id : `vq-${idCounter++}`,
            youtube_url: String(raw.youtube_url),
            youtube_video_id: videoId,
            title:
              raw.title === undefined || raw.title === null
                ? null
                : String(raw.title),
            queue_order:
              typeof raw.queue_order === "number"
                ? raw.queue_order
                : maxOrder + 1,
            status: (raw.status as QueueStatus | undefined) ?? "QUEUED",
            retry_count:
              typeof raw.retry_count === "number" ? raw.retry_count : 0,
            error_log:
              raw.error_log === undefined || raw.error_log === null
                ? null
                : String(raw.error_log),
            created_at:
              typeof raw.created_at === "string"
                ? raw.created_at
                : new Date(1_700_000_000_000 + idCounter * 1000).toISOString(),
            processed_at:
              typeof raw.processed_at === "string" ? raw.processed_at : null,
          };
          state.video_queue.push(newRow);
          inserted.push({ ...newRow });
        }
        return this.formatResult(inserted);
      }

      if (this.action === "update") {
        const updated: VideoQueueItem[] = [];
        for (const row of state.video_queue) {
          if (this.filters.every((fn) => fn(row))) {
            Object.assign(row, this.updatePatch);
            updated.push({ ...row });
          }
        }
        return this.formatResult(updated);
      }

      if (this.action === "delete") {
        const deleted: VideoQueueItem[] = [];
        state.video_queue = state.video_queue.filter((row) => {
          if (this.filters.every((fn) => fn(row))) {
            deleted.push({ ...row });
            return false;
          }
          return true;
        });
        return this.formatResult(deleted);
      }

      // select
      let rows = state.video_queue
        .filter((row) => this.filters.every((fn) => fn(row)))
        .map((row) => ({ ...row }));

      if (this.orders.length > 0) {
        rows.sort((a, b) => {
          for (const { column, ascending } of this.orders) {
            const av = a[column];
            const bv = b[column];
            if (av === bv) continue;
            if (av === null) return ascending ? -1 : 1;
            if (bv === null) return ascending ? 1 : -1;
            const cmp = av < bv ? -1 : 1;
            return ascending ? cmp : -cmp;
          }
          return 0;
        });
      }

      if (this.limitCount !== null) {
        rows = rows.slice(0, this.limitCount);
      }

      return this.formatResult(rows);
    }

    private formatResult(rows: VideoQueueItem[]): { data: unknown; error: unknown } {
      if (this.singleMode === "single") {
        if (rows.length !== 1) {
          return {
            data: null,
            error: { code: "PGRST116", message: "Expected a single row" },
          };
        }
        return { data: rows[0], error: null };
      }
      if (this.singleMode === "maybeSingle") {
        return { data: rows[0] ?? null, error: null };
      }
      return { data: rows, error: null };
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

  const client = {
    from(table: string) {
      if (table !== "video_queue") {
        throw new Error(`Unexpected table in queue test: ${table}`);
      }
      return new FakeVideoQueueQuery();
    },
  } as unknown as SupabaseClient;

  return { client, state };
}

function makeQueueRow(overrides: Partial<VideoQueueItem> & { id: string }): VideoQueueItem {
  return {
    id: overrides.id,
    youtube_url: overrides.youtube_url ?? `https://www.youtube.com/watch?v=${overrides.id}`,
    youtube_video_id: overrides.youtube_video_id ?? `vid_${overrides.id}`,
    title: overrides.title ?? `Title ${overrides.id}`,
    queue_order: overrides.queue_order ?? 1,
    status: overrides.status ?? "QUEUED",
    retry_count: overrides.retry_count ?? 0,
    error_log: overrides.error_log ?? null,
    created_at: overrides.created_at ?? "2026-12-07T08:00:00.000Z",
    processed_at: overrides.processed_at ?? null,
  };
}

describe("Queue API & SupabaseWebRepository (/api/queue)", () => {
  it("createSupabaseWebRepository validates config and instantiates server-only repository without throwing when configured", () => {
    const emptyCfg = getWebEnv({ NODE_ENV: "test" } as unknown as NodeJS.ProcessEnv);
    expect(() => createSupabaseWebRepository(emptyCfg)).toThrow(
      "Supabase belum dikonfigurasi.",
    );

    const validCfg = getWebEnv({
      NODE_ENV: "test",
      SUPABASE_URL: "https://example-project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-secret-key",
    } as unknown as NodeJS.ProcessEnv);
    const repo = createSupabaseWebRepository(validCfg);
    expect(repo).toBeInstanceOf(SupabaseWebRepository);
  });

  it("returns 503 when Supabase environment variables are not configured", async () => {
    const unconfiguredEnv = getWebEnv({ NODE_ENV: "test" } as unknown as NodeJS.ProcessEnv);
    const handlers = createQueueHandlers({ env: unconfiguredEnv });

    const res = await handlers.GET(new NextRequest("http://localhost:3000/api/queue"));
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      error: "Supabase belum dikonfigurasi.",
    });

    if (!getWebEnv().hasSupabase) {
      const defaultRes = await defaultQueueGet(
        new NextRequest("http://localhost:3000/api/queue"),
      );
      expect(defaultRes.status).toBe(503);
    }
  });

  it("GET /api/queue returns active FIFO items sorted by queue_order ASC followed by terminal items sorted by processed_at DESC, created_at DESC, plus accurate QueueSummary", async () => {
    const initialRows: VideoQueueItem[] = [
      makeQueueRow({
        id: "completed-older",
        status: "COMPLETED",
        queue_order: 1,
        created_at: "2026-12-07T01:00:00.000Z",
        processed_at: "2026-12-07T02:00:00.000Z",
      }),
      makeQueueRow({
        id: "queued-second",
        status: "QUEUED",
        queue_order: 4,
        created_at: "2026-12-07T05:00:00.000Z",
      }),
      makeQueueRow({
        id: "failed-newest",
        status: "FAILED",
        queue_order: 2,
        created_at: "2026-12-07T03:00:00.000Z",
        processed_at: "2026-12-07T06:00:00.000Z",
      }),
      makeQueueRow({
        id: "processing-first",
        status: "PROCESSING",
        queue_order: 2,
        created_at: "2026-12-07T04:00:00.000Z",
      }),
      makeQueueRow({
        id: "retry-middle",
        status: "RETRY_TOMORROW",
        queue_order: 3,
        created_at: "2026-12-07T04:30:00.000Z",
      }),
      makeQueueRow({
        id: "completed-tie-newer-created",
        status: "COMPLETED",
        queue_order: 5,
        created_at: "2026-12-07T02:30:00.000Z",
        processed_at: "2026-12-07T02:00:00.000Z",
      }),
    ];

    const { client } = createFakeSupabaseClient(initialRows);
    const repo = new SupabaseWebRepository(client);
    const handlers = createQueueHandlers({ repo });

    const res = await handlers.GET(new NextRequest("http://localhost:3000/api/queue"));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.items.map((item: VideoQueueItem) => item.id)).toEqual([
      "processing-first",
      "retry-middle",
      "queued-second",
      "failed-newest",
      "completed-tie-newer-created",
      "completed-older",
    ]);

    expect(body.summary).toEqual({
      queuedCount: 2, // QUEUED (1) + RETRY_TOMORROW (1)
      processingCount: 1, // PROCESSING (1)
      completedCount: 2, // COMPLETED (2)
      failedCount: 1, // FAILED (1)
    });

    // Pure helpers match directly
    expect(summarizeQueue(initialRows)).toEqual(body.summary);
    expect(sortQueueForDashboard(initialRows).map((i) => i.id)).toEqual(
      body.items.map((i: VideoQueueItem) => i.id),
    );
  });

  it("POST /api/queue normalizes URL, fetches oEmbed title, assigns queue_order = max + 1, inserts QUEUED row, and returns 201", async () => {
    const existing = makeQueueRow({
      id: "existing-1",
      youtube_video_id: "existingId01",
      queue_order: 7,
      status: "COMPLETED",
    });
    const { client, state } = createFakeSupabaseClient([existing]);
    const repo = new SupabaseWebRepository(client);
    const fetchTitle = vi.fn().mockResolvedValue("Rick Astley - Never Gonna Give You Up");
    const handlers = createQueueHandlers({ repo, fetchTitle });

    const req = new NextRequest("http://localhost:3000/api/queue", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ youtubeUrl: "https://youtu.be/dQw4w9WgXcQ" }),
    });

    const res = await handlers.POST(req);
    expect(res.status).toBe(201);
    const body = await res.json();

    expect(fetchTitle).toHaveBeenCalledWith(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    );
    expect(body.item).toMatchObject({
      youtube_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      youtube_video_id: "dQw4w9WgXcQ",
      title: "Rick Astley - Never Gonna Give You Up",
      queue_order: 8,
      status: "QUEUED",
    });
    expect(state.video_queue).toHaveLength(2);
  });

  it("POST /api/queue returns 409 Conflict with existing item when youtube_video_id already exists without inserting duplicate", async () => {
    const existing = makeQueueRow({
      id: "vq-existing",
      youtube_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      youtube_video_id: "dQw4w9WgXcQ",
      title: "Existing Video",
      queue_order: 3,
      status: "QUEUED",
    });
    const { client, state } = createFakeSupabaseClient([existing]);
    const repo = new SupabaseWebRepository(client);
    const fetchTitle = vi.fn().mockResolvedValue("Should Not Insert");
    const handlers = createQueueHandlers({ repo, fetchTitle });

    const req = new NextRequest("http://localhost:3000/api/queue", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        youtubeUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=45s",
      }),
    });

    const res = await handlers.POST(req);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toEqual({
      error: "Video sudah ada di dalam antrean.",
      existing,
    });
    expect(state.video_queue).toHaveLength(1);

    // Direct repository call throws DuplicateVideoError
    await expect(
      repo.enqueueVideo({
        youtubeUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        youtubeVideoId: "dQw4w9WgXcQ",
      }),
    ).rejects.toBeInstanceOf(DuplicateVideoError);
  });

  it("POST /api/queue returns 400 Bad Request on invalid URL or malformed payload", async () => {
    const { client, state } = createFakeSupabaseClient([]);
    const repo = new SupabaseWebRepository(client);
    const handlers = createQueueHandlers({ repo });

    const invalidUrlReq = new NextRequest("http://localhost:3000/api/queue", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ youtubeUrl: "https://vimeo.com/999999" }),
    });
    const res1 = await handlers.POST(invalidUrlReq);
    expect(res1.status).toBe(400);
    const body1 = await res1.json();
    expect(body1.error).toBeTruthy();

    const badJsonReq = new NextRequest("http://localhost:3000/api/queue", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{invalid-json",
    });
    const res2 = await handlers.POST(badJsonReq);
    expect(res2.status).toBe(400);

    expect(state.video_queue).toHaveLength(0);
  });

  it("PATCH /api/queue swaps queue_order up/down among QUEUED/RETRY_TOMORROW items, handles top/bottom boundaries as no-op 200, and rejects non-reorderable statuses", async () => {
    const rows: VideoQueueItem[] = [
      makeQueueRow({ id: "proc-1", status: "PROCESSING", queue_order: 1 }),
      makeQueueRow({ id: "q-1", status: "QUEUED", queue_order: 2 }),
      makeQueueRow({ id: "retry-2", status: "RETRY_TOMORROW", queue_order: 5 }),
      makeQueueRow({ id: "q-3", status: "QUEUED", queue_order: 9 }),
      makeQueueRow({ id: "done-1", status: "COMPLETED", queue_order: 10 }),
      makeQueueRow({ id: "fail-1", status: "FAILED", queue_order: 11 }),
    ];
    const { client, state } = createFakeSupabaseClient(rows);
    const repo = new SupabaseWebRepository(client);
    const handlers = createQueueHandlers({ repo });

    // Boundary top no-op: q-1 is the first reorderable item (proc-1 is PROCESSING)
    const topBoundaryRes = await handlers.PATCH(
      new NextRequest("http://localhost:3000/api/queue", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "q-1", direction: "up" }),
      }),
    );
    expect(topBoundaryRes.status).toBe(200);
    expect(state.video_queue.find((r) => r.id === "q-1")?.queue_order).toBe(2);
    expect(state.video_queue.find((r) => r.id === "proc-1")?.queue_order).toBe(1);

    // Move retry-2 up -> swaps queue_order with q-1 (2 <-> 5)
    const moveUpRes = await handlers.PATCH(
      new NextRequest("http://localhost:3000/api/queue", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "retry-2", direction: "up" }),
      }),
    );
    expect(moveUpRes.status).toBe(200);
    expect(state.video_queue.find((r) => r.id === "retry-2")?.queue_order).toBe(2);
    expect(state.video_queue.find((r) => r.id === "q-1")?.queue_order).toBe(5);

    // Move q-1 down -> swaps queue_order with q-3 (5 <-> 9)
    const moveDownRes = await handlers.PATCH(
      new NextRequest("http://localhost:3000/api/queue", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "q-1", direction: "down" }),
      }),
    );
    expect(moveDownRes.status).toBe(200);
    expect(state.video_queue.find((r) => r.id === "q-1")?.queue_order).toBe(9);
    expect(state.video_queue.find((r) => r.id === "q-3")?.queue_order).toBe(5);

    // Boundary bottom no-op: q-1 is now at bottom of reorderable list
    const bottomBoundaryRes = await handlers.PATCH(
      new NextRequest("http://localhost:3000/api/queue", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "q-1", direction: "down" }),
      }),
    );
    expect(bottomBoundaryRes.status).toBe(200);
    expect(state.video_queue.find((r) => r.id === "q-1")?.queue_order).toBe(9);

    // Reject COMPLETED, PROCESSING, FAILED items with 409 (or 400)
    for (const nonReorderableId of ["proc-1", "done-1", "fail-1"]) {
      const rejectRes = await handlers.PATCH(
        new NextRequest("http://localhost:3000/api/queue", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: nonReorderableId, direction: "up" }),
        }),
      );
      expect([400, 409]).toContain(rejectRes.status);
    }

    // Direct repository call throws QueueConflictError / NotFoundError
    await expect(repo.reorderQueueItem("proc-1", "down")).rejects.toBeInstanceOf(
      QueueConflictError,
    );
    await expect(repo.reorderQueueItem("unknown-id", "up")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("PATCH /api/queue normalizes duplicate queue_order values first so swapping strictly changes relative order", async () => {
    const rows: VideoQueueItem[] = [
      makeQueueRow({
        id: "dup-a",
        status: "QUEUED",
        queue_order: 4,
        created_at: "2026-12-07T08:00:00.000Z",
      }),
      makeQueueRow({
        id: "dup-b",
        status: "QUEUED",
        queue_order: 4,
        created_at: "2026-12-07T08:05:00.000Z",
      }),
      makeQueueRow({
        id: "dup-c",
        status: "RETRY_TOMORROW",
        queue_order: 4,
        created_at: "2026-12-07T08:10:00.000Z",
      }),
    ];
    const { client } = createFakeSupabaseClient(rows);
    const repo = new SupabaseWebRepository(client);
    const handlers = createQueueHandlers({ repo });

    // Before swap: order is dup-a, dup-b, dup-c (all sharing queue_order = 4).
    // Moving dup-b "up" must put dup-b strictly ahead of dup-a!
    const res = await handlers.PATCH(
      new NextRequest("http://localhost:3000/api/queue", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "dup-b", direction: "up" }),
      }),
    );
    expect(res.status).toBe(200);

    const sortedAfter = await repo.listQueue();
    expect(sortedAfter.map((item) => item.id)).toEqual([
      "dup-b",
      "dup-a",
      "dup-c",
    ]);
    // Every queue_order is now distinct and strictly increasing
    expect(sortedAfter[0].queue_order).toBeLessThan(sortedAfter[1].queue_order);
    expect(sortedAfter[1].queue_order).toBeLessThan(sortedAfter[2].queue_order);
  });

  it("DELETE /api/queue?id=<id> returns 409 for PROCESSING, 404 when not found, and 200 { ok: true } when deleting other statuses", async () => {
    const rows: VideoQueueItem[] = [
      makeQueueRow({ id: "proc-item", status: "PROCESSING", queue_order: 1 }),
      makeQueueRow({ id: "queued-item", status: "QUEUED", queue_order: 2 }),
      makeQueueRow({ id: "failed-item", status: "FAILED", queue_order: 3 }),
    ];
    const { client, state } = createFakeSupabaseClient(rows);
    const repo = new SupabaseWebRepository(client);
    const handlers = createQueueHandlers({ repo });

    // PROCESSING -> 409 Conflict
    const procRes = await handlers.DELETE(
      new NextRequest("http://localhost:3000/api/queue?id=proc-item", {
        method: "DELETE",
      }),
    );
    expect(procRes.status).toBe(409);
    expect(state.video_queue.some((r) => r.id === "proc-item")).toBe(true);

    // Unknown ID -> 404 Not Found
    const missingRes = await handlers.DELETE(
      new NextRequest("http://localhost:3000/api/queue?id=does-not-exist", {
        method: "DELETE",
      }),
    );
    expect(missingRes.status).toBe(404);

    // QUEUED -> 200 { ok: true } & removed
    const delQueuedRes = await handlers.DELETE(
      new NextRequest("http://localhost:3000/api/queue?id=queued-item", {
        method: "DELETE",
      }),
    );
    expect(delQueuedRes.status).toBe(200);
    await expect(delQueuedRes.json()).resolves.toEqual({ ok: true });
    expect(state.video_queue.some((r) => r.id === "queued-item")).toBe(false);

    // FAILED -> 200 { ok: true } & removed
    const delFailedRes = await handlers.DELETE(
      new NextRequest("http://localhost:3000/api/queue?id=failed-item", {
        method: "DELETE",
      }),
    );
    expect(delFailedRes.status).toBe(200);
    await expect(delFailedRes.json()).resolves.toEqual({ ok: true });
    expect(state.video_queue.map((r) => r.id)).toEqual(["proc-item"]);
  });

  it("handles SKIPPED queue items as non-active, non-failed, non-reorderable, and deletable", async () => {
    expect(QUEUE_STATUSES).toContain("SKIPPED");

    const rows: VideoQueueItem[] = [
      makeQueueRow({
        id: "queued-1",
        status: "QUEUED",
        queue_order: 1,
        created_at: "2026-12-28T07:00:00.000Z",
      }),
      makeQueueRow({
        id: "skipped-1",
        status: "SKIPPED",
        queue_order: 2,
        error_log: "Dilewati: semua kandidat di bawah ambang skor viralitas (< 70).",
        created_at: "2026-12-28T06:00:00.000Z",
        processed_at: "2026-12-28T08:00:00.000Z",
      }),
      makeQueueRow({
        id: "failed-1",
        status: "FAILED",
        queue_order: 3,
        created_at: "2026-12-28T05:00:00.000Z",
        processed_at: "2026-12-28T07:30:00.000Z",
      }),
    ];

    const { client, state } = createFakeSupabaseClient(rows);
    const repo = new SupabaseWebRepository(client);
    const handlers = createQueueHandlers({ repo });

    const getRes = await handlers.GET(new NextRequest("http://localhost:3000/api/queue"));
    expect(getRes.status).toBe(200);
    const body = await getRes.json();
    expect(body.items.map((item: VideoQueueItem) => item.id)).toEqual([
      "queued-1",
      "skipped-1",
      "failed-1",
    ]);
    expect(body.summary).toEqual({
      queuedCount: 1,
      processingCount: 0,
      completedCount: 0,
      failedCount: 1,
    });

    const patchRes = await handlers.PATCH(
      new NextRequest("http://localhost:3000/api/queue", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "skipped-1", direction: "up" }),
      }),
    );
    expect([400, 409]).toContain(patchRes.status);

    const delRes = await handlers.DELETE(
      new NextRequest("http://localhost:3000/api/queue?id=skipped-1", {
        method: "DELETE",
      }),
    );
    expect(delRes.status).toBe(200);
    expect(state.video_queue.some((r) => r.id === "skipped-1")).toBe(false);
  });
});
