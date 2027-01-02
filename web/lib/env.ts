export interface WebEnv {
  nodeEnv: string;
  isProduction: boolean;
  adminPassword: string | null;
  sessionSecret: string | null;
  cronSecret: string | null;
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
  supabaseServiceRoleKey: string | null;
  githubPat: string | null;
  githubOwner: string | null;
  githubRepo: string | null;
  githubWorkflowRef: string;
  r2AccountId: string | null;
  r2AccessKeyId: string | null;
  r2SecretAccessKey: string | null;
  r2BucketName: string | null;
  r2PublicUrl: string | null;
  tiktokClientKey: string | null;
  tiktokClientSecret: string | null;
  tiktokRedirectUri: string | null;
  tiktokScopes: string;
  tiktokRefreshToken: string | null;
  tiktokAccessToken: string | null;
  tiktokUploadSource: "PULL_FROM_URL" | "FILE_UPLOAD";
  appBaseUrl: string | null;
  hasAuth: boolean;
  hasSupabase: boolean;
  hasGithub: boolean;
  hasR2: boolean;
  hasTiktokOauthApp: boolean;
}

function clean(value: string | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function cleanUrl(value: string | undefined): string | null {
  const cleaned = clean(value);
  if (!cleaned) {
    return null;
  }
  const stripped = cleaned.replace(/\/+$/, "");
  return stripped.length > 0 ? stripped : null;
}

export function getWebEnv(env: NodeJS.ProcessEnv = process.env): WebEnv {
  const nodeEnv = clean(env.NODE_ENV) ?? "development";
  const isProduction = nodeEnv === "production";

  const adminPassword = clean(env.ADMIN_PASSWORD);
  const sessionSecret = clean(env.SESSION_SECRET);
  const cronSecret = clean(env.CRON_SECRET);

  const supabaseUrl =
    cleanUrl(env.SUPABASE_URL) ?? cleanUrl(env.NEXT_PUBLIC_SUPABASE_URL);
  const supabaseAnonKey = clean(env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  const supabaseServiceRoleKey = clean(env.SUPABASE_SERVICE_ROLE_KEY);

  const githubPat = clean(env.GITHUB_PAT);
  const githubOwner = clean(env.GITHUB_OWNER);
  const githubRepo = clean(env.GITHUB_REPO);
  const githubWorkflowRef = clean(env.GITHUB_WORKFLOW_REF) ?? "main";

  const r2AccountId = clean(env.R2_ACCOUNT_ID);
  const r2AccessKeyId = clean(env.R2_ACCESS_KEY_ID);
  const r2SecretAccessKey = clean(env.R2_SECRET_ACCESS_KEY);
  const r2BucketName = clean(env.R2_BUCKET_NAME);
  const r2PublicUrl = cleanUrl(env.R2_PUBLIC_URL);

  const tiktokClientKey = clean(env.TIKTOK_CLIENT_KEY);
  const tiktokClientSecret = clean(env.TIKTOK_CLIENT_SECRET);
  const tiktokRedirectUri = cleanUrl(env.TIKTOK_REDIRECT_URI);
  const tiktokScopes =
    clean(env.TIKTOK_SCOPES) ??
    "user.info.basic,video.upload,video.publish";
  const tiktokRefreshToken = clean(env.TIKTOK_REFRESH_TOKEN);
  const tiktokAccessToken = clean(env.TIKTOK_ACCESS_TOKEN);
  const rawUploadSource = (clean(env.TIKTOK_UPLOAD_SOURCE) ?? "PULL_FROM_URL").toUpperCase();
  const tiktokUploadSource: "PULL_FROM_URL" | "FILE_UPLOAD" =
    rawUploadSource === "FILE_UPLOAD" ? "FILE_UPLOAD" : "PULL_FROM_URL";
  const appBaseUrl = cleanUrl(env.APP_BASE_URL);

  const hasAuth = Boolean(adminPassword && sessionSecret);
  const hasSupabase = Boolean(supabaseUrl && supabaseServiceRoleKey);
  const hasGithub = Boolean(githubPat && githubOwner && githubRepo);
  const hasR2 = Boolean(
    r2AccountId && r2AccessKeyId && r2SecretAccessKey && r2BucketName,
  );
  const hasTiktokOauthApp = Boolean(tiktokClientKey && tiktokClientSecret);

  return {
    nodeEnv,
    isProduction,
    adminPassword,
    sessionSecret,
    cronSecret,
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    githubPat,
    githubOwner,
    githubRepo,
    githubWorkflowRef,
    r2AccountId,
    r2AccessKeyId,
    r2SecretAccessKey,
    r2BucketName,
    r2PublicUrl,
    tiktokClientKey,
    tiktokClientSecret,
    tiktokRedirectUri,
    tiktokScopes,
    tiktokRefreshToken,
    tiktokAccessToken,
    tiktokUploadSource,
    appBaseUrl,
    hasAuth,
    hasSupabase,
    hasGithub,
    hasR2,
    hasTiktokOauthApp,
  };
}
