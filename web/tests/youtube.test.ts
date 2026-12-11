import { afterEach, describe, expect, it, vi } from "vitest";
import {
  InvalidYoutubeUrlError,
  extractYoutubeVideoId,
  fetchYoutubeOembedTitle,
  normalizeYoutubeUrl,
} from "@/lib/youtube";

describe("YouTube URL utilities", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("extracts video IDs accurately across watch, mobile, music, youtu.be, shorts, live, and embed URLs", () => {
    expect(
      extractYoutubeVideoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=12s"),
    ).toBe("dQw4w9WgXcQ");
    expect(
      extractYoutubeVideoId("https://m.youtube.com/watch?v=dQw4w9WgXcQ"),
    ).toBe("dQw4w9WgXcQ");
    expect(
      extractYoutubeVideoId("https://music.youtube.com/watch?v=dQw4w9WgXcQ"),
    ).toBe("dQw4w9WgXcQ");
    expect(
      extractYoutubeVideoId("https://youtu.be/dQw4w9WgXcQ?si=abc"),
    ).toBe("dQw4w9WgXcQ");
    expect(
      extractYoutubeVideoId("https://www.youtu.be/dQw4w9WgXcQ"),
    ).toBe("dQw4w9WgXcQ");
    expect(
      extractYoutubeVideoId("https://www.youtube.com/shorts/abc_123-XYZ"),
    ).toBe("abc_123-XYZ");
    expect(
      extractYoutubeVideoId("https://www.youtube.com/live/liveId98765"),
    ).toBe("liveId98765");
    expect(
      extractYoutubeVideoId("https://www.youtube.com/embed/embedId1234"),
    ).toBe("embedId1234");
  });

  it("rejects non-YouTube domains, spoofed domains, missing IDs, invalid characters, and non-URLs", () => {
    const invalidInputs = [
      "https://vimeo.com/12345678",
      "https://evil-youtube.com/watch?v=dQw4w9WgXcQ",
      "https://youtu.be.evil.com/dQw4w9WgXcQ",
      "https://www.youtube.com/watch",
      "https://www.youtube.com/watch?v=",
      "https://www.youtube.com/shorts/",
      "https://youtu.be/",
      "https://www.youtube.com/watch?v=bad$id!",
      "https://www.youtube.com/watch?v=abc",
      "https://www.youtube.com/watch?v=thisVideoIdIsWayTooLong12345",
      "ftp://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "not-a-url",
      "   ",
    ];

    for (const input of invalidInputs) {
      expect(() => extractYoutubeVideoId(input)).toThrow(InvalidYoutubeUrlError);
    }

    try {
      extractYoutubeVideoId("https://evil-youtube.com/watch?v=dQw4w9WgXcQ");
    } catch (err) {
      expect(err).toBeInstanceOf(InvalidYoutubeUrlError);
      expect((err as Error).message).toMatch(/YouTube/i);
    }
  });

  it("trims whitespace and normalizes YouTube URLs to canonical watch format", () => {
    const result = normalizeYoutubeUrl("   https://youtu.be/dQw4w9WgXcQ?si=xyz   ");
    expect(result).toEqual({
      videoId: "dQw4w9WgXcQ",
      canonicalUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    });
  });

  it("fetches and trims oEmbed title on 200 with encoded URL and abort signal", async () => {
    const canonicalUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const okFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ title: "  Podcast Episode #42  " }),
    });

    const title = await fetchYoutubeOembedTitle(
      canonicalUrl,
      okFetch as unknown as typeof fetch,
    );

    expect(title).toBe("Podcast Episode #42");
    expect(okFetch).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = okFetch.mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    expect(calledUrl).toBe(
      "https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ&format=json",
    );
    expect(calledInit?.signal).toBeInstanceOf(AbortSignal);
  });

  it("returns null without throwing on non-200, invalid JSON, empty title, network error, or 3000ms timeout", async () => {
    const canonicalUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

    const non200Fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({ title: "Ignored" }),
    });
    expect(
      await fetchYoutubeOembedTitle(
        canonicalUrl,
        non200Fetch as unknown as typeof fetch,
      ),
    ).toBeNull();

    const badJsonFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token < in JSON");
      },
    });
    expect(
      await fetchYoutubeOembedTitle(
        canonicalUrl,
        badJsonFetch as unknown as typeof fetch,
      ),
    ).toBeNull();

    const emptyTitleFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ title: "   " }),
    });
    expect(
      await fetchYoutubeOembedTitle(
        canonicalUrl,
        emptyTitleFetch as unknown as typeof fetch,
      ),
    ).toBeNull();

    const networkErrFetch = vi
      .fn()
      .mockRejectedValue(new Error("connect ECONNREFUSED"));
    expect(
      await fetchYoutubeOembedTitle(
        canonicalUrl,
        networkErrFetch as unknown as typeof fetch,
      ),
    ).toBeNull();

    vi.useFakeTimers();
    const hangingFetch = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted.", "AbortError"));
          });
        }),
    );

    const pendingTitle = fetchYoutubeOembedTitle(
      canonicalUrl,
      hangingFetch as unknown as typeof fetch,
    );
    await vi.advanceTimersByTimeAsync(3000);
    expect(await pendingTitle).toBeNull();
  });
});
