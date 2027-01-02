import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getWebEnv, type WebEnv } from "@/lib/env";

export type R2ClientConfig = Pick<
  WebEnv,
  "r2AccountId" | "r2AccessKeyId" | "r2SecretAccessKey"
>;

export type R2EnvConfig = R2ClientConfig & Pick<WebEnv, "r2BucketName">;

export interface S3LikeClient {
  send(command: unknown): Promise<unknown>;
}

export interface R2ObjectStreamResult {
  body: ReadableStream<Uint8Array> | null;
  contentType: string;
  contentLength: number | null;
  contentRange: string | null;
  status: 200 | 206;
}

export interface GetR2ObjectStreamDeps extends DeleteR2ObjectDeps {
  range?: string | null;
  headOnly?: boolean;
}

export interface DeleteR2ObjectDeps {
  bucketName?: string | null;
  s3Client?: S3LikeClient;
  env?: R2EnvConfig;
}

function normalizeObjectKey(objectKey: string): string {
  const normalized =
    typeof objectKey === "string" ? objectKey.trim().replace(/^\/+/, "") : "";
  if (!normalized) {
    throw new Error("Object key R2 tidak boleh kosong.");
  }
  return normalized;
}

export function resolveR2PublicUrl(
  objectKey: string,
  publicBaseUrl?: string | null,
): string {
  const rawBase =
    publicBaseUrl === undefined ? getWebEnv().r2PublicUrl : publicBaseUrl;
  const base =
    typeof rawBase === "string" ? rawBase.trim().replace(/\/+$/, "") : "";
  if (!base) {
    throw new Error("R2_PUBLIC_URL belum dikonfigurasi.");
  }

  const key = normalizeObjectKey(objectKey);
  return `${base}/${key}`;
}

export function createR2S3Client(cfg: R2ClientConfig = getWebEnv()): S3Client {
  const accountId = cfg.r2AccountId?.trim() ?? "";
  const accessKeyId = cfg.r2AccessKeyId?.trim() ?? "";
  const secretAccessKey = cfg.r2SecretAccessKey?.trim() ?? "";

  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error("Konfigurasi kredensial Cloudflare R2 belum lengkap.");
  }

  return new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId,
      secretAccessKey,
    },
  });
}

export async function deleteR2Object(
  objectKey: string,
  deps: DeleteR2ObjectDeps = {},
): Promise<void> {
  const key = normalizeObjectKey(objectKey);
  const envCfg = deps.env ?? getWebEnv();
  const bucket =
    deps.bucketName?.trim() || envCfg.r2BucketName?.trim() || "";

  if (!bucket) {
    throw new Error("Nama bucket Cloudflare R2 belum dikonfigurasi.");
  }

  const client = deps.s3Client ?? createR2S3Client(envCfg);
  await client.send(
    new DeleteObjectCommand({
      Bucket: bucket,
      Key: key,
    }),
  );
}

function toWebReadableStream(body: unknown): ReadableStream<Uint8Array> | null {
  if (!body) {
    return null;
  }
  if (typeof (body as { transformToWebStream?: unknown }).transformToWebStream === "function") {
    return (body as { transformToWebStream: () => ReadableStream<Uint8Array> }).transformToWebStream();
  }
  if (body instanceof ReadableStream) {
    return body as ReadableStream<Uint8Array>;
  }
  if (Symbol.asyncIterator in (body as object)) {
    const iterable = body as AsyncIterable<Uint8Array | Buffer | string>;
    return new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const chunk of iterable) {
            if (chunk instanceof Uint8Array) {
              controller.enqueue(chunk);
            } else if (typeof chunk === "string") {
              controller.enqueue(new TextEncoder().encode(chunk));
            } else {
              controller.enqueue(new Uint8Array(chunk));
            }
          }
          controller.close();
        } catch (err) {
          controller.error(err);
        }
      },
    });
  }
  return null;
}

export async function getR2ObjectStream(
  objectKey: string,
  deps: GetR2ObjectStreamDeps = {},
): Promise<R2ObjectStreamResult> {
  const key = normalizeObjectKey(objectKey);
  const envCfg = deps.env ?? getWebEnv();
  const bucket =
    deps.bucketName?.trim() || envCfg.r2BucketName?.trim() || "";

  if (!bucket) {
    throw new Error("Nama bucket Cloudflare R2 belum dikonfigurasi.");
  }

  const client = deps.s3Client ?? createR2S3Client(envCfg);

  if (deps.headOnly) {
    const head = (await client.send(
      new HeadObjectCommand({
        Bucket: bucket,
        Key: key,
      }),
    )) as { ContentType?: string; ContentLength?: number };
    return {
      body: null,
      contentType: head.ContentType || "video/mp4",
      contentLength:
        typeof head.ContentLength === "number" ? head.ContentLength : null,
      contentRange: null,
      status: 200,
    };
  }

  const rangeHeader =
    typeof deps.range === "string" && deps.range.trim().length > 0
      ? deps.range.trim()
      : undefined;

  const res = (await client.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ...(rangeHeader ? { Range: rangeHeader } : {}),
    }),
  )) as {
    Body?: unknown;
    ContentType?: string;
    ContentLength?: number;
    ContentRange?: string;
  };

  return {
    body: toWebReadableStream(res.Body),
    contentType: res.ContentType || "video/mp4",
    contentLength:
      typeof res.ContentLength === "number" ? res.ContentLength : null,
    contentRange:
      typeof res.ContentRange === "string" ? res.ContentRange : null,
    status: rangeHeader && res.ContentRange ? 206 : 200,
  };
}
