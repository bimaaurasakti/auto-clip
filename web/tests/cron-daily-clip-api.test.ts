import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { getWebEnv, type WebEnv } from "@/lib/env";
import {
  createCronDailyClipHandler,
  getStartOfTodayWibUtc,
} from "@/lib/handlers/cron-daily-clip";

function makeEnv(overrides: Partial<WebEnv> = {}): WebEnv {
  return {
    ...getWebEnv({ NODE_ENV: "test" }),
    cronSecret: "super-secret-cron-token-1234567890",
    hasSupabase: true,
    supabaseUrl: "https://example.supabase.co",
    supabaseServiceRoleKey: "service-role-key",
    hasGithub: true,
    githubPat: "ghp_test",
    githubOwner: "acme",
    githubRepo: "autoclip",
    ...overrides,
  };
}

function makeRequest(authHeader?: string): NextRequest {
  const headers = new Headers();
  if (authHeader) {
    headers.set("authorization", authHeader);
  }
  return new NextRequest("https://autoclip.example/api/cron/daily-clip", {
    method: "POST",
    headers,
  });
}

describe("POST /api/cron/daily-clip", () => {
  it("computes start of today WIB in UTC accurately", () => {
    // 2026-12-29T01:15:00Z is 2026-12-29T08:15:00+07:00
    // Start of WIB day is 2026-12-29T00:00:00+07:00 == 2026-12-28T17:00:00.000Z
    const start = getStartOfTodayWibUtc(new Date("2026-12-29T01:15:00.000Z"));
    expect(start.toISOString()).toBe("2026-12-28T17:00:00.000Z");
  });

  it("returns 503 when CRON_SECRET is not configured", async () => {
    const handler = createCronDailyClipHandler({
      env: makeEnv({ cronSecret: null }),
    });
    const res = await handler(makeRequest("Bearer anything"));
    expect(res.status).toBe(503);
  });

  it("returns 401 when Authorization header is missing or invalid", async () => {
    const handler = createCronDailyClipHandler({ env: makeEnv() });
    expect((await handler(makeRequest())).status).toBe(401);
    expect((await handler(makeRequest("Bearer wrong-token"))).status).toBe(401);
    expect((await handler(makeRequest("Basic abc"))).status).toBe(401);
  });

  it("skips trigger when global queue is paused", async () => {
    const triggerWorkflow = vi.fn();
    const handler = createCronDailyClipHandler({
      env: makeEnv(),
      getRepo: () => ({
        getQueuePauseState: async () => ({ isPaused: true, updatedAt: null }),
        hasProcessedQueueSince: async () => false,
      }),
      triggerWorkflow,
    });

    const res = await handler(
      makeRequest("Bearer super-secret-cron-token-1234567890"),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.skipped).toBe(true);
    expect(body.reason).toBe("paused");
    expect(triggerWorkflow).not.toHaveBeenCalled();
  });

  it("skips trigger when a video was already processed today (WIB)", async () => {
    const hasProcessedQueueSince = vi.fn(async () => true);
    const triggerWorkflow = vi.fn();
    const handler = createCronDailyClipHandler({
      env: makeEnv(),
      now: () => new Date("2026-12-29T00:01:00.000Z"),
      getRepo: () => ({
        getQueuePauseState: async () => ({ isPaused: false, updatedAt: null }),
        hasProcessedQueueSince,
      }),
      triggerWorkflow,
    });

    const res = await handler(
      makeRequest("Bearer super-secret-cron-token-1234567890"),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.skipped).toBe(true);
    expect(body.reason).toBe("already_processed_today");
    expect(hasProcessedQueueSince).toHaveBeenCalledWith(
      "2026-12-28T17:00:00.000Z",
    );
    expect(triggerWorkflow).not.toHaveBeenCalled();
  });

  it("triggers daily_clipper.yml with source=cron when active and not yet run today", async () => {
    const triggerWorkflow = vi.fn(async () => ({
      ok: true as const,
      message: "Workflow daily_clipper.yml berhasil dipicu di GitHub Actions.",
      ref: "main",
      youtubeUrl: null,
    }));
    const handler = createCronDailyClipHandler({
      env: makeEnv(),
      getRepo: () => ({
        getQueuePauseState: async () => ({ isPaused: false, updatedAt: null }),
        hasProcessedQueueSince: async () => false,
      }),
      triggerWorkflow,
    });

    const res = await handler(
      makeRequest("Bearer super-secret-cron-token-1234567890"),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.triggered).toBe(true);
    expect(body.skipped).toBe(false);
    expect(triggerWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({ source: "cron" }),
    );
  });
});
