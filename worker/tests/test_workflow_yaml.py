from pathlib import Path
import yaml


def test_daily_clipper_workflow_structure() -> None:
    wf_path = Path(".github/workflows/daily_clipper.yml")
    assert wf_path.exists()
    data = yaml.safe_load(wf_path.read_text(encoding="utf-8"))

    # PyYAML parses `on:` as boolean True unless quoted; support both
    triggers = data.get("on") if "on" in data else data.get(True)
    assert "schedule" in triggers
    assert "workflow_dispatch" in triggers
    assert "clip" in data["jobs"]
    steps = data["jobs"]["clip"]["steps"]
    assert any("worker/requirements.txt" in str(s) for s in steps)


def test_daily_clipper_workflow_constraints() -> None:
    wf_path = Path(".github/workflows/daily_clipper.yml")
    assert wf_path.exists()
    data = yaml.safe_load(wf_path.read_text(encoding="utf-8"))

    triggers = data.get("on") if "on" in data else data.get(True)
    assert triggers["schedule"] == [{"cron": "23 0 * * *"}]

    yt_input = triggers["workflow_dispatch"]["inputs"]["youtube_url"]
    assert yt_input["required"] is False
    assert yt_input["type"] == "string"

    source_input = triggers["workflow_dispatch"]["inputs"]["source"]
    assert source_input["required"] is False
    assert source_input["default"] == "manual"
    assert set(source_input["options"]) == {"manual", "cron"}

    steps = data["jobs"]["clip"]["steps"]
    steps_str = str(steps)
    assert "3.11" in steps_str
    assert "ffmpeg" in steps_str
    assert "/tmp/yt_cookies.txt" in steps_str
    assert "python -m worker.main_clipper" in steps_str

    cleanup_steps = [s for s in steps if "/tmp/yt_cookies.txt" in str(s.get("run", "")) and s.get("if") == "always()"]
    assert len(cleanup_steps) == 1

    worker_step = next(s for s in steps if s.get("name") == "Run AutoClip Worker")
    env = worker_step["env"]
    for secret_key in (
        "SUPABASE_URL",
        "SUPABASE_SERVICE_ROLE_KEY",
        "R2_ACCOUNT_ID",
        "R2_ACCESS_KEY_ID",
        "R2_SECRET_ACCESS_KEY",
        "R2_BUCKET_NAME",
        "R2_PUBLIC_URL",
    ):
        assert secret_key in env


def test_publish_clip_workflow_structure_and_secrets() -> None:
    wf_path = Path(".github/workflows/publish_clip.yml")
    assert wf_path.exists()
    data = yaml.safe_load(wf_path.read_text(encoding="utf-8"))

    triggers = data.get("on") if "on" in data else data.get(True)
    assert "workflow_dispatch" in triggers
    clip_input = triggers["workflow_dispatch"]["inputs"]["clip_id"]
    assert clip_input["required"] is True
    assert clip_input["type"] == "string"

    assert "publish" in data["jobs"]
    steps = data["jobs"]["publish"]["steps"]
    steps_str = str(steps)
    assert "3.11" in steps_str
    assert "worker/requirements.txt" in steps_str
    assert "python -m worker.main_publisher" in steps_str

    pub_step = next(s for s in steps if s.get("name") == "Run Multi-Platform Publisher")
    env = pub_step["env"]
    for key in (
        "INPUT_CLIP_ID",
        "SUPABASE_URL",
        "SUPABASE_SERVICE_ROLE_KEY",
        "R2_ACCOUNT_ID",
        "R2_ACCESS_KEY_ID",
        "R2_SECRET_ACCESS_KEY",
        "R2_BUCKET_NAME",
        "R2_PUBLIC_URL",
        "YT_CLIENT_ID",
        "YT_CLIENT_SECRET",
        "YT_REFRESH_TOKEN",
        "IG_USER_ID",
        "IG_ACCESS_TOKEN",
        "TIKTOK_ACCESS_TOKEN",
    ):
        assert key in env


def test_rerender_clip_workflow_structure() -> None:
    wf_path = Path(".github/workflows/rerender_clip.yml")
    assert wf_path.exists()
    data = yaml.safe_load(wf_path.read_text(encoding="utf-8"))

    triggers = data.get("on") if "on" in data else data.get(True)
    assert "workflow_dispatch" in triggers
    inputs = triggers["workflow_dispatch"]["inputs"]
    clip_input = inputs["clip_id"]
    assert clip_input["required"] is True
    assert clip_input["type"] == "string"
    assert inputs["mode"]["default"] == "auto"
    assert inputs["runner_target"]["default"] == "self-hosted"
    assert "self-hosted" in str(data["jobs"]["rerender"]["runs-on"])

    steps = data["jobs"]["rerender"]["steps"]
    steps_str = str(steps)
    assert "ffmpeg" in steps_str
    assert "python -m worker.main_rerender" in steps_str
    assert "--mode" in steps_str
    assert "GEMINI_API_KEY" not in steps_str
    for step in steps:
        if step.get("shell") == "bash":
            assert "runner.os != 'Windows'" in str(step.get("if", ""))


def test_rss_ingest_workflow_structure() -> None:
    wf_path = Path(".github/workflows/rss_ingest.yml")
    assert wf_path.exists()
    data = yaml.safe_load(wf_path.read_text(encoding="utf-8"))

    triggers = data.get("on") if "on" in data else data.get(True)
    assert "schedule" in triggers
    assert "workflow_dispatch" in triggers

    steps = data["jobs"]["ingest"]["steps"]
    steps_str = str(steps)
    assert "python -m worker.rss_ingest" in steps_str


def test_sync_analytics_and_scheduled_publish_workflows() -> None:
    sync_path = Path(".github/workflows/sync_analytics.yml")
    assert sync_path.exists()
    sync_data = yaml.safe_load(sync_path.read_text(encoding="utf-8"))
    sync_triggers = sync_data.get("on") if "on" in sync_data else sync_data.get(True)
    assert "schedule" in sync_triggers
    assert "workflow_dispatch" in sync_triggers
    sync_steps = sync_data["jobs"]["sync"]["steps"]
    assert "python -m worker.sync_analytics" in str(sync_steps)

    pub_path = Path(".github/workflows/publish_clip.yml")
    pub_data = yaml.safe_load(pub_path.read_text(encoding="utf-8"))
    pub_triggers = pub_data.get("on") if "on" in pub_data else pub_data.get(True)
    assert "schedule" in pub_triggers
    assert "--process-due" in str(pub_data["jobs"]["publish"]["steps"])


def test_workflows_never_reference_secrets_in_if_expressions() -> None:
    workflows_dir = Path(".github/workflows")
    for wf_path in sorted(workflows_dir.glob("*.yml")):
        data = yaml.safe_load(wf_path.read_text(encoding="utf-8"))
        for job_name, job in (data.get("jobs") or {}).items():
            job_if = str(job.get("if", ""))
            assert "secrets." not in job_if, f"{wf_path.name} job {job_name} references secrets in if:"
            for step in job.get("steps") or []:
                step_if = str(step.get("if", ""))
                assert "secrets." not in step_if, (
                    f"{wf_path.name} step {step.get('name')} references secrets in if:"
                )


def test_yt_dlp_workflows_configure_deno_and_default_ejs_extras() -> None:
    reqs = Path("worker/requirements.txt").read_text(encoding="utf-8")
    assert "yt-dlp[default]" in reqs
    assert "bgutil-ytdlp-pot-provider" in reqs

    for wf_name in ("daily_clipper.yml", "rerender_clip.yml"):
        wf_text = Path(f".github/workflows/{wf_name}").read_text(encoding="utf-8")
        assert "denoland/setup-deno@v2" in wf_text, f"{wf_name} missing setup-deno"
        assert 'pip install --upgrade "yt-dlp[default]"' in wf_text, f"{wf_name} missing yt-dlp upgrade"
        assert "YT_DLP_PROXY" in wf_text, f"{wf_name} missing YT_DLP_PROXY"
        assert "brainicism/bgutil-ytdlp-pot-provider" in wf_text, f"{wf_name} missing bgutil-provider"
        assert "YT_DLP_POT_BASE_URL" in wf_text, f"{wf_name} missing YT_DLP_POT_BASE_URL"
        assert "docker rm -f bgutil-provider" in wf_text, f"{wf_name} missing bgutil-provider cleanup"

    daily_text = Path(".github/workflows/daily_clipper.yml").read_text(encoding="utf-8")
    assert "cloudflare-warp" in daily_text
    assert "WARP_PROXY" in daily_text


def test_daily_clipper_workflow_has_early_pause_check_and_force_override() -> None:
    wf_path = Path(".github/workflows/daily_clipper.yml")
    data = yaml.safe_load(wf_path.read_text(encoding="utf-8"))

    assert "check-queue-status" in data["jobs"]
    check_job = data["jobs"]["check-queue-status"]
    assert "should_run" in check_job["outputs"]
    check_steps_str = str(check_job["steps"])
    assert "app_settings" in check_steps_str
    assert "queue_paused" in check_steps_str
    assert "processed_at=gte." in check_steps_str
    assert "INPUT_SOURCE" in check_steps_str

    clip_job = data["jobs"]["clip"]
    assert clip_job["needs"] == "check-queue-status"
    assert "needs.check-queue-status.outputs.should_run == 'true'" in str(clip_job["if"])

    worker_step = next(s for s in clip_job["steps"] if s.get("name") == "Run AutoClip Worker")
    assert "--force" in str(worker_step.get("run", ""))
    assert 'INPUT_SOURCE" != "cron"' in str(worker_step.get("run", ""))
    assert "EVENT_NAME" in worker_step["env"]
    assert "INPUT_SOURCE" in worker_step["env"]
    assert "MIN_VIRALITY_SCORE" in worker_step["env"]


def test_workflows_disable_default_autoclip_watermark() -> None:
    for wf_name in ("daily_clipper.yml", "rerender_clip.yml"):
        wf_text = Path(f".github/workflows/{wf_name}").read_text(encoding="utf-8")
        assert "@AutoClip" not in wf_text, f"{wf_name} should not default WATERMARK_TEXT to @AutoClip"
        assert "WATERMARK_TEXT: ${{ vars.WATERMARK_TEXT || '' }}" in wf_text
