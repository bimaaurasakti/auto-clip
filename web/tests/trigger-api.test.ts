import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { getWebEnv } from "@/lib/env";
import {
  GithubTriggerApiError,
  GithubTriggerConfigError,
  triggerDailyClipperWorkflow,
  triggerPublishClipWorkflow,
} from "@/lib/github";
import { createTriggerHandler } from "@/lib/handlers/trigger";

const configuredEnv = getWebEnv({
  NODE_ENV: "test",
  GITHUB_PAT: "ghp_secret_pat_token",
  GITHUB_OWNER: "bima-dev",
  GITHUB_REPO: "AutoClip",
  GITHUB_WORKFLOW_REF: "main",
} as unknown as NodeJS.ProcessEnv);

const unconfiguredEnv = getWebEnv({
  NODE_ENV: "test",
} as unknown as NodeJS.ProcessEnv);

describe("Trigger API & GitHub Actions workflow_dispatch (/api/trigger)", () => {
  it("POST /api/trigger dispatches daily_clipper.yml with expected headers, ref, and inputs (with and without optional youtubeUrl) and returns 200 on GitHub 204", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const handler = createTriggerHandler({
      env: configuredEnv,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    // 1. Without body / optional youtubeUrl -> inputs: {}
    const emptyReq = new NextRequest("http://localhost:3000/api/trigger", {
      method: "POST",
    });
    const res1 = await handler(emptyReq);
    expect(res1.status).toBe(200);
    const body1 = await res1.json();
    expect(body1.ok).toBe(true);
    expect(typeof body1.message).toBe("string");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl1, calledInit1] = fetchMock.mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(calledUrl1).toBe(
      "https://api.github.com/repos/bima-dev/AutoClip/actions/workflows/daily_clipper.yml/dispatches",
    );
    expect(calledInit1.method).toBe("POST");
    expect(calledInit1.headers).toMatchObject({
      Authorization: "Bearer ghp_secret_pat_token",
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    });
    expect(JSON.parse(String(calledInit1.body))).toEqual({
      ref: "main",
      inputs: {},
    });

    // 2. With valid optional youtubeUrl -> normalized canonical URL in inputs.youtube_url
    const withUrlReq = new NextRequest("http://localhost:3000/api/trigger", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ youtubeUrl: "https://youtu.be/dQw4w9WgXcQ" }),
    });
    const res2 = await handler(withUrlReq);
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    expect(body2.ok).toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, calledInit2] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(JSON.parse(String(calledInit2.body))).toEqual({
      ref: "main",
      inputs: {
        youtube_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      },
    });
  });

  it("POST /api/trigger rejects invalid optional youtubeUrl or malformed JSON with 400 without calling GitHub API", async () => {
    const fetchMock = vi.fn();
    const handler = createTriggerHandler({
      env: configuredEnv,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const invalidUrlReq = new NextRequest("http://localhost:3000/api/trigger", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ youtubeUrl: "https://example.com/not-youtube" }),
    });
    const res1 = await handler(invalidUrlReq);
    expect(res1.status).toBe(400);
    const body1 = await res1.json();
    expect(body1.error).toBeTruthy();

    const malformedReq = new NextRequest("http://localhost:3000/api/trigger", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad-json",
    });
    const res2 = await handler(malformedReq);
    expect(res2.status).toBe(400);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("POST /api/trigger returns 503 when GitHub credentials are missing and 502 when GitHub API returns an error status", async () => {
    // Missing credentials -> 503
    const unconfiguredFetch = vi.fn();
    const unconfiguredHandler = createTriggerHandler({
      env: unconfiguredEnv,
      fetchImpl: unconfiguredFetch as unknown as typeof fetch,
    });
    const res503 = await unconfiguredHandler(
      new NextRequest("http://localhost:3000/api/trigger", { method: "POST" }),
    );
    expect(res503.status).toBe(503);
    const body503 = await res503.json();
    expect(body503.error).toBeTruthy();
    expect(unconfiguredFetch).not.toHaveBeenCalled();

    await expect(
      triggerDailyClipperWorkflow({ env: unconfiguredEnv }),
    ).rejects.toBeInstanceOf(GithubTriggerConfigError);

    // GitHub upstream 401 / 404 / 422 -> 502 Bad Gateway
    for (const upstreamStatus of [401, 404, 422]) {
      const failFetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: "Upstream GitHub failure" }), {
          status: upstreamStatus,
          headers: { "content-type": "application/json" },
        }),
      );
      const failHandler = createTriggerHandler({
        env: configuredEnv,
        fetchImpl: failFetch as unknown as typeof fetch,
      });

      const res502 = await failHandler(
        new NextRequest("http://localhost:3000/api/trigger", {
          method: "POST",
        }),
      );
      expect(res502.status).toBe(502);
      const body502 = await res502.json();
      expect(body502.error).toBeTruthy();
      expect(body502.upstreamStatus).toBe(upstreamStatus);
      expect(body502.upstreamMessage).toBe("Upstream GitHub failure");

      await expect(
        triggerDailyClipperWorkflow({
          env: configuredEnv,
          fetchImpl: failFetch as unknown as typeof fetch,
        }),
      ).rejects.toBeInstanceOf(GithubTriggerApiError);
    }
  });

  it("triggerPublishClipWorkflow dispatches publish_clip.yml with inputs.clip_id and validates configuration & upstream errors", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));

    const result = await triggerPublishClipWorkflow({
      clipId: "  clip-uuid-123  ",
      env: configuredEnv,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result).toEqual({
      ok: true,
      message: "Workflow publish_clip.yml berhasil dipicu di GitHub Actions.",
      ref: "main",
      clipId: "clip-uuid-123",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "https://api.github.com/repos/bima-dev/AutoClip/actions/workflows/publish_clip.yml/dispatches",
    );
    expect(JSON.parse(String(init.body))).toEqual({
      ref: "main",
      inputs: { clip_id: "clip-uuid-123" },
    });

    await expect(
      triggerPublishClipWorkflow({
        clipId: "   ",
        env: configuredEnv,
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/clip_id/i);

    await expect(
      triggerPublishClipWorkflow({
        clipId: "clip-uuid-123",
        env: unconfiguredEnv,
      }),
    ).rejects.toBeInstanceOf(GithubTriggerConfigError);
  });
});
