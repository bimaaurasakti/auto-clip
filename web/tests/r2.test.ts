import { DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import {
  createR2S3Client,
  deleteR2Object,
  resolveR2PublicUrl,
} from "@/lib/r2";

describe("Cloudflare R2 utilities", () => {
  describe("resolveR2PublicUrl", () => {
    it("joins publicBaseUrl and objectKey cleanly without double slashes", () => {
      expect(
        resolveR2PublicUrl("/clips/q1/clip_1.mp4", "https://pub-123.r2.dev/"),
      ).toBe("https://pub-123.r2.dev/clips/q1/clip_1.mp4");

      expect(
        resolveR2PublicUrl("clips/q1/clip_1.mp4", "https://pub-123.r2.dev"),
      ).toBe("https://pub-123.r2.dev/clips/q1/clip_1.mp4");

      expect(
        resolveR2PublicUrl(
          "///clips/q1/clip_1.mp4",
          "https://pub-123.r2.dev///",
        ),
      ).toBe("https://pub-123.r2.dev/clips/q1/clip_1.mp4");
    });

    it("throws when publicBaseUrl or objectKey is empty", () => {
      expect(() => resolveR2PublicUrl("clips/q1/clip_1.mp4", "")).toThrow();
      expect(() => resolveR2PublicUrl("clips/q1/clip_1.mp4", "   ")).toThrow();
      expect(() => resolveR2PublicUrl("clips/q1/clip_1.mp4", null)).toThrow();
      expect(() =>
        resolveR2PublicUrl("", "https://pub-123.r2.dev"),
      ).toThrow();
      expect(() =>
        resolveR2PublicUrl("///", "https://pub-123.r2.dev"),
      ).toThrow();
    });
  });

  describe("createR2S3Client", () => {
    it("constructs an S3Client with region auto and Cloudflare R2 endpoint", async () => {
      const client = createR2S3Client({
        r2AccountId: "acc987xyz",
        r2AccessKeyId: "ak_test_123",
        r2SecretAccessKey: "sk_test_456",
      });

      expect(client).toBeInstanceOf(S3Client);
      expect(await client.config.region()).toBe("auto");

      const endpoint = await client.config.endpoint?.();
      expect(endpoint?.protocol).toBe("https:");
      expect(endpoint?.hostname).toBe("acc987xyz.r2.cloudflarestorage.com");
    });

    it("throws if R2 credentials are incomplete", () => {
      expect(() =>
        createR2S3Client({
          r2AccountId: null,
          r2AccessKeyId: "ak",
          r2SecretAccessKey: "sk",
        }),
      ).toThrow();
    });
  });

  describe("deleteR2Object", () => {
    it("sends DeleteObjectCommand via injected s3Client and normalizes leading slashes", async () => {
      const send = vi.fn().mockResolvedValue({});

      await deleteR2Object("///clips/q1/clip_1.mp4", {
        bucketName: "autoclip",
        s3Client: { send },
      });

      expect(send).toHaveBeenCalledTimes(1);
      const command = send.mock.calls[0][0];
      expect(command).toBeInstanceOf(DeleteObjectCommand);
      expect(command.input).toEqual({
        Bucket: "autoclip",
        Key: "clips/q1/clip_1.mp4",
      });
    });

    it("throws a clear error when objectKey or bucket/config is missing", async () => {
      const send = vi.fn().mockResolvedValue({});

      await expect(
        deleteR2Object("   ", { bucketName: "autoclip", s3Client: { send } }),
      ).rejects.toThrow();

      await expect(
        deleteR2Object("///", { bucketName: "autoclip", s3Client: { send } }),
      ).rejects.toThrow();

      await expect(
        deleteR2Object("clips/q1/clip_1.mp4", {
          bucketName: "",
          s3Client: { send },
          env: {
            r2AccountId: null,
            r2AccessKeyId: null,
            r2SecretAccessKey: null,
            r2BucketName: null,
          },
        }),
      ).rejects.toThrow();

      await expect(
        deleteR2Object("clips/q1/clip_1.mp4", {
          env: {
            r2AccountId: null,
            r2AccessKeyId: null,
            r2SecretAccessKey: null,
            r2BucketName: "autoclip",
          },
        }),
      ).rejects.toThrow();
    });
  });
});
