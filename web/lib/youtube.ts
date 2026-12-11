const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{6,20}$/;
const OEMBED_TIMEOUT_MS = 3000;

export class InvalidYoutubeUrlError extends Error {
  constructor(
    message = "URL YouTube tidak valid. Masukkan link video, Shorts, atau Live YouTube yang benar.",
  ) {
    super(message);
    this.name = "InvalidYoutubeUrlError";
  }
}

export interface NormalizedYoutubeUrl {
  videoId: string;
  canonicalUrl: string;
}

export function extractYoutubeVideoId(rawUrl: string): string {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) {
    throw new InvalidYoutubeUrlError();
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new InvalidYoutubeUrlError();
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new InvalidYoutubeUrlError();
  }

  const hostname = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split("/").filter(Boolean);
  let candidate: string | null = null;

  if (hostname === "youtu.be" || hostname === "www.youtu.be") {
    candidate = segments[0] ?? null;
  } else if (hostname === "youtube.com" || hostname.endsWith(".youtube.com")) {
    if (segments[0] === "watch") {
      candidate = parsed.searchParams.get("v");
    } else if (
      segments[0] === "shorts" ||
      segments[0] === "live" ||
      segments[0] === "embed"
    ) {
      candidate = segments[1] ?? null;
    }
  } else {
    throw new InvalidYoutubeUrlError(
      "Domain URL bukan YouTube. Gunakan link youtube.com atau youtu.be.",
    );
  }

  if (!candidate || !VIDEO_ID_PATTERN.test(candidate)) {
    throw new InvalidYoutubeUrlError();
  }

  return candidate;
}

export function normalizeYoutubeUrl(rawUrl: string): NormalizedYoutubeUrl {
  const videoId = extractYoutubeVideoId(
    typeof rawUrl === "string" ? rawUrl.trim() : "",
  );
  return {
    videoId,
    canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

export async function fetchYoutubeOembedTitle(
  canonicalUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const endpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OEMBED_TIMEOUT_MS);

  try {
    const response = await fetchImpl(endpoint, { signal: controller.signal });
    if (
      !response.ok ||
      (typeof response.status === "number" && response.status !== 200)
    ) {
      return null;
    }

    const payload: unknown = await response.json();
    if (typeof payload !== "object" || payload === null || !("title" in payload)) {
      return null;
    }

    const rawTitle = (payload as { title?: unknown }).title;
    if (typeof rawTitle !== "string") {
      return null;
    }

    const title = rawTitle.trim();
    return title.length > 0 ? title : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
