import { describe, expect, it } from "vitest";
import {
  formatClipDuration,
  formatCompactNumber,
  formatCountdownDuration,
  formatRelativeOrDate,
  formatScheduledDateTime,
  formatSecondsToTimestamp,
  getNextDailyClipRun,
  resolvePlatformPublishSummaries,
} from "@/lib/format";

describe("formatSecondsToTimestamp", () => {
  it("formats zero and sub-minute values as MM:SS", () => {
    expect(formatSecondsToTimestamp(0)).toBe("00:00");
    expect(formatSecondsToTimestamp(9)).toBe("00:09");
    expect(formatSecondsToTimestamp(59.9)).toBe("00:59");
  });

  it("formats multi-minute values as MM:SS", () => {
    expect(formatSecondsToTimestamp(125.4)).toBe("02:05");
    expect(formatSecondsToTimestamp(3599)).toBe("59:59");
  });

  it("formats hour-long values as HH:MM:SS", () => {
    expect(formatSecondsToTimestamp(3600)).toBe("01:00:00");
    expect(formatSecondsToTimestamp(3661)).toBe("01:01:01");
  });

  it("clamps negative or non-finite values to 00:00", () => {
    expect(formatSecondsToTimestamp(-12)).toBe("00:00");
    expect(formatSecondsToTimestamp(Number.NaN)).toBe("00:00");
    expect(formatSecondsToTimestamp(Number.POSITIVE_INFINITY)).toBe("00:00");
  });
});

describe("formatClipDuration", () => {
  it("formats sub-minute clip durations in seconds", () => {
    expect(formatClipDuration(120, 165.2)).toBe("45s");
    expect(formatClipDuration(10, 10)).toBe("0s");
    expect(formatClipDuration(50, 30)).toBe("0s");
  });

  it("formats minute-or-longer clip durations cleanly", () => {
    expect(formatClipDuration(0, 60)).toBe("1m");
    expect(formatClipDuration(0, 75)).toBe("1m 15s");
  });
});

describe("formatRelativeOrDate", () => {
  const now = new Date("2026-12-11T12:00:00.000Z");

  it("returns '-' for empty or invalid timestamps", () => {
    expect(formatRelativeOrDate(null, now)).toBe("-");
    expect(formatRelativeOrDate(undefined, now)).toBe("-");
    expect(formatRelativeOrDate("", now)).toBe("-");
    expect(formatRelativeOrDate("not-a-date", now)).toBe("-");
  });

  it("formats recent relative times in Indonesian", () => {
    expect(formatRelativeOrDate("2026-12-11T11:59:40.000Z", now)).toBe(
      "Baru saja",
    );
    expect(formatRelativeOrDate("2026-12-11T11:45:00.000Z", now)).toBe(
      "15 menit lalu",
    );
    expect(formatRelativeOrDate("2026-12-11T09:00:00.000Z", now)).toBe(
      "3 jam lalu",
    );
    expect(formatRelativeOrDate("2026-12-09T12:00:00.000Z", now)).toBe(
      "2 hari lalu",
    );
  });

  it("formats older timestamps as a readable date", () => {
    const formatted = formatRelativeOrDate("2026-11-01T12:00:00.000Z", now);
    expect(formatted).toContain("2026");
    expect(formatted).not.toBe("-");
  });
});

describe("resolvePlatformPublishSummaries", () => {
  it("maps target_platforms and publish_results across PARTIAL_FAILED and PUBLISHING states", () => {
    const partialSummaries = resolvePlatformPublishSummaries({
      validation_status: "PARTIAL_FAILED",
      target_platforms: ["youtube", "tiktok", "instagram"],
      publish_results: {
        youtube: {
          status: "PUBLISHED",
          external_id: "yt-1",
          url: "https://youtube.com/shorts/yt-1",
          error: null,
        },
        tiktok: {
          status: "FAILED",
          external_id: null,
          url: null,
          error: "Token expired",
        },
        instagram: {
          status: "SKIPPED",
          external_id: null,
          url: null,
          error: "Missing IG_ACCESS_TOKEN",
        },
      },
    });

    expect(partialSummaries).toEqual([
      {
        platform: "youtube",
        label: "YouTube Shorts",
        state: "PUBLISHED",
        url: "https://youtube.com/shorts/yt-1",
        error: null,
      },
      {
        platform: "tiktok",
        label: "TikTok",
        state: "FAILED",
        url: null,
        error: "Token expired",
      },
      {
        platform: "instagram",
        label: "Instagram Reels",
        state: "SKIPPED",
        url: null,
        error: "Missing IG_ACCESS_TOKEN",
      },
    ]);

    // During retry (PUBLISHING), already PUBLISHED stays PUBLISHED while pending/failed becomes PUBLISHING
    const retryingSummaries = resolvePlatformPublishSummaries({
      validation_status: "PUBLISHING",
      target_platforms: ["youtube", "tiktok"],
      publish_results: {
        youtube: {
          status: "PUBLISHED",
          url: "https://youtube.com/shorts/yt-1",
        },
        tiktok: {
          status: "FAILED",
          error: "Token expired",
        },
      },
    });

    expect(retryingSummaries).toEqual([
      {
        platform: "youtube",
        label: "YouTube Shorts",
        state: "PUBLISHED",
        url: "https://youtube.com/shorts/yt-1",
        error: null,
      },
      {
        platform: "tiktok",
        label: "TikTok",
        state: "PUBLISHING",
        url: null,
        error: null,
      },
    ]);
  });

  it("maps SCHEDULED publish_results state and formats compact analytics and scheduled dates", () => {
    const scheduled = resolvePlatformPublishSummaries({
      validation_status: "PUBLISHING",
      target_platforms: ["youtube", "tiktok"],
      publish_results: {
        youtube: { status: "PUBLISHED", url: "https://youtube.com/shorts/yt-1" },
        tiktok: { status: "SCHEDULED" },
      },
    });
    expect(scheduled).toEqual([
      {
        platform: "youtube",
        label: "YouTube Shorts",
        state: "PUBLISHED",
        url: "https://youtube.com/shorts/yt-1",
        error: null,
      },
      {
        platform: "tiktok",
        label: "TikTok",
        state: "SCHEDULED",
        url: null,
        error: null,
      },
    ]);

    expect(formatCompactNumber(0)).toBe("0");
    expect(formatCompactNumber(420)).toBe("420");
    expect(formatCompactNumber(1250)).toBe("1.3 rb");
    expect(formatCompactNumber(2_500_000)).toBe("2.5 jt");
    expect(formatScheduledDateTime("2026-12-11T11:00:00Z")).toContain("18.00");
    expect(formatScheduledDateTime(null)).toBe("-");
  });
});

describe("countdown helpers", () => {
  it("computes the next 00:00 UTC (07:00 WIB) daily run", () => {
    expect(
      getNextDailyClipRun(new Date("2026-12-28T08:30:00.000Z")).toISOString(),
    ).toBe("2026-12-29T00:00:00.000Z");

    expect(
      getNextDailyClipRun(new Date("2026-12-28T00:00:00.000Z")).toISOString(),
    ).toBe("2026-12-29T00:00:00.000Z");

    expect(
      getNextDailyClipRun(new Date("2026-12-28T23:59:59.000Z")).toISOString(),
    ).toBe("2026-12-29T00:00:00.000Z");
  });

  it("formats countdown durations strictly as HH:MM:SS and clamps to 00:00:00", () => {
    const target = Date.parse("2026-12-29T00:00:00.000Z");
    expect(
      formatCountdownDuration(target, Date.parse("2026-12-28T08:30:15.000Z")),
    ).toBe("15:29:45");
    expect(
      formatCountdownDuration(target, Date.parse("2026-12-28T23:55:04.000Z")),
    ).toBe("00:04:56");
    expect(formatCountdownDuration(target, target)).toBe("00:00:00");
    expect(formatCountdownDuration(target, target + 5000)).toBe("00:00:00");
  });
});
