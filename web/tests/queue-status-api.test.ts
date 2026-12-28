import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import type { WebEnv } from "@/lib/env";
import { createQueueStatusHandlers } from "@/lib/handlers/queue-status";
import type { QueuePauseState, WebRepository } from "@/lib/supabase";

const CONFIGURED_ENV: WebEnv = {
  supabaseUrl: "https://demo.supabase.co",
  supabaseServiceRoleKey: "srv-key",
  r2AccountId: null,
  r2AccessKeyId: null,
  r2SecretAccessKey: null,
  r2BucketName: null,
  r2PublicUrl: null,
  githubPat: null,
  githubOwner: null,
  githubRepo: null,
  githubWorkflowRef: "main",
  adminPassword: null,
  sessionSecret: null,
  hasSupabase: true,
  hasR2: false,
  hasGithub: false,
  hasAuth: false,
};

function makeFakeRepo(initialPaused = false) {
  let state: QueuePauseState = {
    isPaused: initialPaused,
    updatedAt: "2026-12-28T00:00:00.000Z",
  };
  const repo = {
    async getQueuePauseState(): Promise<QueuePauseState> {
      return state;
    },
    async setQueuePaused(paused: boolean): Promise<QueuePauseState> {
      state = {
        isPaused: paused,
        updatedAt: "2026-12-28T08:00:00.000Z",
      };
      return state;
    },
  } as unknown as WebRepository;
  return { repo };
}

describe("/api/queue/status handlers", () => {
  it("returns 503 when Supabase is unconfigured", async () => {
    const handlers = createQueueStatusHandlers({
      env: { ...CONFIGURED_ENV, hasSupabase: false, supabaseUrl: null, supabaseServiceRoleKey: null },
    });
    const getRes = await handlers.GET(new NextRequest("http://localhost/api/queue/status"));
    expect(getRes.status).toBe(503);

    const patchRes = await handlers.PATCH(
      new NextRequest("http://localhost/api/queue/status", {
        method: "PATCH",
        body: JSON.stringify({ paused: true }),
      }),
    );
    expect(patchRes.status).toBe(503);
  });

  it("reads and toggles queue pause state", async () => {
    const { repo } = makeFakeRepo(false);
    const handlers = createQueueStatusHandlers({ repo, env: CONFIGURED_ENV });

    const initialRes = await handlers.GET(new NextRequest("http://localhost/api/queue/status"));
    expect(initialRes.status).toBe(200);
    expect(await initialRes.json()).toEqual({
      isPaused: false,
      updatedAt: "2026-12-28T00:00:00.000Z",
    });

    const pauseRes = await handlers.PATCH(
      new NextRequest("http://localhost/api/queue/status", {
        method: "PATCH",
        body: JSON.stringify({ paused: true }),
      }),
    );
    expect(pauseRes.status).toBe(200);
    expect(await pauseRes.json()).toEqual({
      ok: true,
      isPaused: true,
      updatedAt: "2026-12-28T08:00:00.000Z",
    });

    const afterRes = await handlers.GET(new NextRequest("http://localhost/api/queue/status"));
    expect(await afterRes.json()).toEqual({
      isPaused: true,
      updatedAt: "2026-12-28T08:00:00.000Z",
    });
  });

  it("rejects invalid PATCH payloads with 400", async () => {
    const { repo } = makeFakeRepo(false);
    const handlers = createQueueStatusHandlers({ repo, env: CONFIGURED_ENV });

    const badJson = await handlers.PATCH(
      new NextRequest("http://localhost/api/queue/status", {
        method: "PATCH",
        body: "{bad",
      }),
    );
    expect(badJson.status).toBe(400);

    const badType = await handlers.PATCH(
      new NextRequest("http://localhost/api/queue/status", {
        method: "PATCH",
        body: JSON.stringify({ paused: "yes" }),
      }),
    );
    expect(badType.status).toBe(400);
  });
});
