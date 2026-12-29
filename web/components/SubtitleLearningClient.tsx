"use client";

import { useState, type FormEvent } from "react";
import { Plus, Trash, WarningCircle } from "@phosphor-icons/react";
import type {
  SubtitleCorrectionItem,
  SubtitleCorrectionScope,
  SubtitleEditLogItem,
  SubtitleLearningStats,
} from "@/lib/types";

interface Props {
  initialRules: SubtitleCorrectionItem[];
  initialLogs: SubtitleEditLogItem[];
  initialStats: SubtitleLearningStats;
}

export function SubtitleLearningClient({
  initialRules,
  initialLogs,
  initialStats,
}: Props) {
  const [rules, setRules] = useState<SubtitleCorrectionItem[]>(initialRules);
  const [logs] = useState<SubtitleEditLogItem[]>(initialLogs);
  const [stats, setStats] = useState<SubtitleLearningStats>(initialStats);
  const [scopeFilter, setScopeFilter] = useState<"ALL" | SubtitleCorrectionScope>("ALL");
  const [search, setSearch] = useState("");
  const [wrongText, setWrongText] = useState("");
  const [correctText, setCorrectText] = useState("");
  const [newScope, setNewScope] = useState<SubtitleCorrectionScope>("GLOBAL");
  const [newChannelId, setNewChannelId] = useState("");
  const [autoApply, setAutoApply] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const visibleRules = rules.filter((r) => {
    if (scopeFilter !== "ALL" && r.scope !== scopeFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      r.wrong_text.toLowerCase().includes(q) ||
      r.correct_text.toLowerCase().includes(q) ||
      (r.channel_id ?? "").toLowerCase().includes(q)
    );
  });

  function recomputeStats(nextRules: SubtitleCorrectionItem[]) {
    setStats((prev) => ({
      ...prev,
      totalRules: nextRules.length,
      activeRules: nextRules.filter((r) => r.is_active).length,
      autoApplyRules: nextRules.filter((r) => r.is_active && r.auto_apply_rule).length,
    }));
  }

  async function handleAddRule(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!wrongText.trim() || !correctText.trim()) {
      setError("Kata salah dan kata benar wajib diisi.");
      return;
    }
    if (newScope === "CHANNEL" && !newChannelId.trim()) {
      setError("Channel ID wajib diisi untuk aturan khusus channel.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/subtitle-learning", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          wrong_text: wrongText.trim(),
          correct_text: correctText.trim(),
          scope: newScope,
          channel_id: newScope === "CHANNEL" ? newChannelId.trim() : null,
          auto_apply_rule: autoApply,
        }),
      });
      const json = (await res.json()) as { item?: SubtitleCorrectionItem; error?: string };
      if (!res.ok || !json.item) {
        throw new Error(json.error ?? "Gagal menambah aturan.");
      }
      const next = [json.item, ...rules];
      setRules(next);
      recomputeStats(next);
      setWrongText("");
      setCorrectText("");
      setNewChannelId("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menambah aturan.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggle(
    item: SubtitleCorrectionItem,
    field: "is_active" | "auto_apply_rule",
  ) {
    setError(null);
    const nextVal = !item[field];
    try {
      const res = await fetch(`/api/subtitle-learning/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: nextVal }),
      });
      const json = (await res.json()) as { item?: SubtitleCorrectionItem; error?: string };
      if (!res.ok || !json.item) {
        throw new Error(json.error ?? "Gagal memperbarui aturan.");
      }
      const next = rules.map((r) => (r.id === item.id ? json.item! : r));
      setRules(next);
      recomputeStats(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memperbarui aturan.");
    }
  }

  async function handleDelete(id: string) {
    setError(null);
    try {
      const res = await fetch(`/api/subtitle-learning/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(json.error ?? "Gagal menghapus aturan.");
      }
      const next = rules.filter((r) => r.id !== id);
      setRules(next);
      recomputeStats(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menghapus aturan.");
    }
  }

  return (
    <div className="space-y-6">
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-zinc-800 bg-[#121215] p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-zinc-400">
            Aturan &amp; Hotword Aktif
          </p>
          <p className="mt-1 font-mono text-2xl font-semibold text-zinc-50">
            {stats.activeRules}
            <span className="ml-2 text-xs font-normal text-zinc-500">
              / {stats.totalRules} total
            </span>
          </p>
        </div>
        <div className="rounded-xl border border-zinc-800 bg-[#121215] p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-zinc-400">
            Auto-Ganti (&ge; 2x)
          </p>
          <p className="mt-1 font-mono text-2xl font-semibold text-emerald-400">
            {stats.autoApplyRules}
          </p>
        </div>
        <div className="rounded-xl border border-zinc-800 bg-[#121215] p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-zinc-400">
            Rata-Rata Edit / Klip
          </p>
          <p className="mt-1 font-mono text-2xl font-semibold text-amber-300">
            {stats.avgEditsPerClip}
            <span className="ml-2 text-xs font-normal text-zinc-500">
              ({stats.totalEditLogs} sesi edit)
            </span>
          </p>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200"
        >
          <WarningCircle size={18} className="mt-0.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      <section className="rounded-2xl border border-zinc-800 bg-[#121215] p-5">
        <h2 className="text-sm font-semibold text-zinc-100">
          Tambah Aturan / Hotword Manual
        </h2>
        <form
          onSubmit={handleAddRule}
          className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-12"
        >
          <input
            type="text"
            value={wrongText}
            onChange={(e) => setWrongText(e.target.value)}
            placeholder="Kata salah (mis. otoklip)"
            className="rounded-lg border border-zinc-800 bg-[#09090B] px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none md:col-span-3"
          />
          <input
            type="text"
            value={correctText}
            onChange={(e) => setCorrectText(e.target.value)}
            placeholder="Kata benar (mis. AutoClip)"
            className="rounded-lg border border-zinc-800 bg-[#09090B] px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none md:col-span-3"
          />
          <select
            value={newScope}
            onChange={(e) => setNewScope(e.target.value as SubtitleCorrectionScope)}
            className="rounded-lg border border-zinc-800 bg-[#09090B] px-3 py-2 text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none md:col-span-2"
          >
            <option value="GLOBAL">Global</option>
            <option value="CHANNEL">Per-Channel</option>
          </select>
          {newScope === "CHANNEL" ? (
            <input
              type="text"
              value={newChannelId}
              onChange={(e) => setNewChannelId(e.target.value)}
              placeholder="Channel ID"
              className="rounded-lg border border-zinc-800 bg-[#09090B] px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none md:col-span-2"
            />
          ) : (
            <label className="flex items-center gap-2 text-xs text-zinc-300 md:col-span-2">
              <input
                type="checkbox"
                checked={autoApply}
                onChange={(e) => setAutoApply(e.target.checked)}
                className="rounded border-zinc-700 bg-[#09090B] text-emerald-500"
              />
              Auto-ganti langsung
            </label>
          )}
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 transition-colors hover:bg-emerald-400 disabled:opacity-60 md:col-span-2"
          >
            <Plus size={16} weight="bold" />
            <span>{submitting ? "Menyimpan..." : "Tambah"}</span>
          </button>
        </form>
      </section>

      <section className="rounded-2xl border border-zinc-800 bg-[#121215] p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-sm font-semibold text-zinc-100">
            Kamus Koreksi &amp; Hotword ({visibleRules.length})
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {(["ALL", "GLOBAL", "CHANNEL"] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setScopeFilter(s)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  scopeFilter === s
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : "border-zinc-800 bg-[#09090B] text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {s === "ALL" ? "Semua" : s}
              </button>
            ))}
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari kata..."
              className="rounded-lg border border-zinc-800 bg-[#09090B] px-3 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-b border-zinc-800 text-xs uppercase tracking-wider text-zinc-400">
                <th className="py-2 pr-4">Salah</th>
                <th className="py-2 pr-4">Benar</th>
                <th className="py-2 pr-4">Cakupan</th>
                <th className="py-2 pr-4">Frekuensi</th>
                <th className="py-2 pr-4">Auto-Ganti</th>
                <th className="py-2 pr-4">Aktif</th>
                <th className="py-2 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {visibleRules.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-sm text-zinc-500">
                    Belum ada koreksi subtitle yang terekam. Edit subtitle di halaman Review Klip untuk mulai melatih kamus.
                  </td>
                </tr>
              ) : (
                visibleRules.map((rule) => (
                  <tr key={rule.id} className="text-zinc-200">
                    <td className="py-2.5 pr-4 font-mono text-xs text-rose-300">
                      {rule.wrong_text}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-emerald-300">
                      {rule.correct_text}
                    </td>
                    <td className="py-2.5 pr-4 text-xs text-zinc-400">
                      {rule.scope === "CHANNEL" ? `CHANNEL (${rule.channel_id})` : "GLOBAL"}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-zinc-300">
                      {rule.occurrence_count}x
                    </td>
                    <td className="py-2.5 pr-4">
                      <button
                        type="button"
                        onClick={() => handleToggle(rule, "auto_apply_rule")}
                        className={`rounded-md border px-2 py-0.5 text-xs font-medium ${
                          rule.auto_apply_rule
                            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                            : "border-zinc-700 bg-zinc-900 text-zinc-400"
                        }`}
                      >
                        {rule.auto_apply_rule ? "Ya" : "Hotword"}
                      </button>
                    </td>
                    <td className="py-2.5 pr-4">
                      <button
                        type="button"
                        onClick={() => handleToggle(rule, "is_active")}
                        className={`rounded-md border px-2 py-0.5 text-xs font-medium ${
                          rule.is_active
                            ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
                            : "border-zinc-700 bg-zinc-900 text-zinc-500"
                        }`}
                      >
                        {rule.is_active ? "Aktif" : "Nonaktif"}
                      </button>
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => handleDelete(rule.id)}
                        className="inline-flex items-center justify-center rounded-lg border border-zinc-800 p-1.5 text-zinc-400 hover:border-rose-500/40 hover:text-rose-300"
                        aria-label={`Hapus aturan ${rule.wrong_text}`}
                      >
                        <Trash size={15} />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-2xl border border-zinc-800 bg-[#121215] p-5">
        <h2 className="text-sm font-semibold text-zinc-100">
          Riwayat Contoh Koreksi Terbaru (Few-Shot Gemini)
        </h2>
        <div className="mt-3 space-y-2">
          {logs.length === 0 ? (
            <p className="text-sm text-zinc-500">Belum ada riwayat edit subtitle.</p>
          ) : (
            logs.slice(0, 10).map((log) => (
              <div
                key={log.id}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800/80 bg-[#09090B] px-3 py-2 text-xs"
              >
                {(log.replacements ?? []).map((r, idx) => (
                  <span
                    key={`${log.id}-${idx}`}
                    className="inline-flex items-center gap-1.5 rounded bg-zinc-900 px-2 py-0.5 font-mono"
                  >
                    <span className="text-rose-300">{r.wrong}</span>
                    <span className="text-zinc-500">&rarr;</span>
                    <span className="text-emerald-300">{r.right}</span>
                  </span>
                ))}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
