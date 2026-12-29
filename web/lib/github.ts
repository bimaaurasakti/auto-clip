import { getWebEnv, type WebEnv } from "@/lib/env";
import { normalizeYoutubeUrl } from "@/lib/youtube";

export class GithubTriggerConfigError extends Error {
  constructor(
    message = "Integrasi GitHub Actions belum dikonfigurasi (GITHUB_PAT / GITHUB_OWNER / GITHUB_REPO).",
  ) {
    super(message);
    this.name = "GithubTriggerConfigError";
  }
}

export class GithubTriggerApiError extends Error {
  readonly status: number;
  readonly details: string;

  constructor(message: string, status: number, details = "") {
    super(message);
    this.name = "GithubTriggerApiError";
    this.status = status;
    this.details = details;
  }
}

async function dispatchGithubWorkflow(
  workflowFile: string,
  inputs: Record<string, string>,
  options?: { env?: WebEnv; fetchImpl?: typeof fetch },
): Promise<string> {
  const envCfg = options?.env ?? getWebEnv();
  const fetchImpl = options?.fetchImpl ?? fetch;

  if (
    !envCfg.hasGithub ||
    !envCfg.githubPat ||
    !envCfg.githubOwner ||
    !envCfg.githubRepo
  ) {
    throw new GithubTriggerConfigError();
  }

  const endpoint = `https://api.github.com/repos/${encodeURIComponent(envCfg.githubOwner)}/${encodeURIComponent(envCfg.githubRepo)}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`;
  const ref = envCfg.githubWorkflowRef || "main";

  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${envCfg.githubPat}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ref, inputs }),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new GithubTriggerApiError(
      "Gagal menghubungi GitHub Actions API.",
      502,
      detail,
    );
  }

  if (!response.ok) {
    let details = "";
    try {
      details = await response.text();
    } catch {
      details = "";
    }
    throw new GithubTriggerApiError(
      `GitHub Actions API mengembalikan status ${response.status}.`,
      response.status,
      details,
    );
  }

  return ref;
}

export interface TriggerDailyClipperOptions {
  youtubeUrl?: string;
  source?: "manual" | "cron";
  env?: WebEnv;
  fetchImpl?: typeof fetch;
}

export interface TriggerDailyClipperResult {
  ok: true;
  message: string;
  ref: string;
  youtubeUrl: string | null;
}

export async function triggerDailyClipperWorkflow(
  options?: TriggerDailyClipperOptions,
): Promise<TriggerDailyClipperResult> {
  let canonicalUrl: string | null = null;
  if (typeof options?.youtubeUrl === "string" && options.youtubeUrl.trim().length > 0) {
    canonicalUrl = normalizeYoutubeUrl(options.youtubeUrl).canonicalUrl;
  }

  const inputs: Record<string, string> = {};
  if (canonicalUrl) {
    inputs.youtube_url = canonicalUrl;
  }
  if (options?.source) {
    inputs.source = options.source;
  }

  const ref = await dispatchGithubWorkflow("daily_clipper.yml", inputs, options);

  return {
    ok: true,
    message: "Workflow daily_clipper.yml berhasil dipicu di GitHub Actions.",
    ref,
    youtubeUrl: canonicalUrl,
  };
}

export interface TriggerPublishClipOptions {
  clipId: string;
  env?: WebEnv;
  fetchImpl?: typeof fetch;
}

export interface TriggerPublishClipResult {
  ok: true;
  message: string;
  ref: string;
  clipId: string;
}

export async function triggerPublishClipWorkflow(
  options: TriggerPublishClipOptions,
): Promise<TriggerPublishClipResult> {
  const normalizedClipId =
    typeof options?.clipId === "string" ? options.clipId.trim() : "";
  if (!normalizedClipId) {
    throw new Error("Parameter clip_id wajib diisi untuk memicu publish_clip.yml.");
  }

  const ref = await dispatchGithubWorkflow(
    "publish_clip.yml",
    { clip_id: normalizedClipId },
    options,
  );

  return {
    ok: true,
    message: "Workflow publish_clip.yml berhasil dipicu di GitHub Actions.",
    ref,
    clipId: normalizedClipId,
  };
}

export type RerenderMode = "auto" | "subtitle_only" | "full";

export interface TriggerRerenderClipOptions extends TriggerPublishClipOptions {
  mode?: RerenderMode;
  prevStartTime?: number;
}

export async function triggerRerenderClipWorkflow(
  options: TriggerRerenderClipOptions,
): Promise<TriggerPublishClipResult> {
  const normalizedClipId =
    typeof options?.clipId === "string" ? options.clipId.trim() : "";
  if (!normalizedClipId) {
    throw new Error("Parameter clip_id wajib diisi untuk memicu rerender_clip.yml.");
  }

  const inputs: Record<string, string> = { clip_id: normalizedClipId };
  if (options.mode) {
    inputs.mode = options.mode;
  }
  if (typeof options.prevStartTime === "number" && Number.isFinite(options.prevStartTime)) {
    inputs.prev_start_time = String(options.prevStartTime);
  }

  const ref = await dispatchGithubWorkflow(
    "rerender_clip.yml",
    inputs,
    options,
  );

  return {
    ok: true,
    message: "Workflow rerender_clip.yml berhasil dipicu di GitHub Actions.",
    ref,
    clipId: normalizedClipId,
  };
}
