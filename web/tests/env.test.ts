import { describe, expect, it } from "vitest";
import { getWebEnv } from "@/lib/env";

describe("getWebEnv", () => {
  it("resolves SUPABASE_URL from SUPABASE_URL or NEXT_PUBLIC_SUPABASE_URL and strips trailing slashes", () => {
    const cfg = getWebEnv({
      NODE_ENV: "test",
      ADMIN_PASSWORD: "secret-password",
      SESSION_SECRET: "0123456789abcdef0123456789abcdef",
      NEXT_PUBLIC_SUPABASE_URL: "https://abc.supabase.co/",
      SUPABASE_SERVICE_ROLE_KEY: "srv-role-key",
      GITHUB_PAT: "ghp_123",
      GITHUB_OWNER: "bima",
      GITHUB_REPO: "autoclip",
      R2_ACCOUNT_ID: "acc123",
      R2_ACCESS_KEY_ID: "ak123",
      R2_SECRET_ACCESS_KEY: "sk123",
      R2_BUCKET_NAME: "autoclip-bucket",
      R2_PUBLIC_URL: "https://pub-xyz.r2.dev/",
    } as unknown as NodeJS.ProcessEnv);

    expect(cfg.supabaseUrl).toBe("https://abc.supabase.co");
    expect(cfg.hasSupabase).toBe(true);
    expect(cfg.hasGithub).toBe(true);
    expect(cfg.hasAuth).toBe(true);
    expect(cfg.hasR2).toBe(true);
    expect(cfg.githubWorkflowRef).toBe("main");
    expect(cfg.r2PublicUrl).toBe("https://pub-xyz.r2.dev");
  });

  it("flags missing integrations cleanly without throwing", () => {
    const cfg = getWebEnv({ NODE_ENV: "test" } as unknown as NodeJS.ProcessEnv);
    expect(cfg.hasSupabase).toBe(false);
    expect(cfg.hasGithub).toBe(false);
    expect(cfg.hasAuth).toBe(false);
    expect(cfg.hasR2).toBe(false);
  });
});
