import { DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getWebEnv, type WebEnv } from "@/lib/env";

export type R2ClientConfig = Pick<
  WebEnv,
  "r2AccountId" | "r2AccessKeyId" | "r2SecretAccessKey"
>;

export type R2EnvConfig = R2ClientConfig & Pick<WebEnv, "r2BucketName">;

export interface S3LikeClient {
  send(command: DeleteObjectCommand): Promise<unknown>;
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
