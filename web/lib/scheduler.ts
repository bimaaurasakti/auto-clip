export const PRIME_TIME_HOURS_WIB = [12, 18, 20] as const;

export interface PrimeTimeSlot {
  iso: string;
  localInputValue: string;
  label: string;
}

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const MIN_LEAD_MS = 15 * 60 * 1000;

function padTwo(n: number): string {
  return String(n).padStart(2, "0");
}

export function toDateTimeLocalValue(iso: string | null | undefined): string {
  if (!iso) {
    return "";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const yyyy = date.getFullYear();
  const mm = padTwo(date.getMonth() + 1);
  const dd = padTwo(date.getDate());
  const hh = padTwo(date.getHours());
  const min = padTwo(date.getMinutes());
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

export function parseDateTimeLocalToIso(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString();
}

export function getNextPrimeTimeSlots(
  now: Date = new Date(),
  count = 3,
): PrimeTimeSlot[] {
  const safeCount = Math.max(1, Math.min(6, Math.floor(count)));
  const minAllowedMs = now.getTime() + MIN_LEAD_MS;
  const wibNow = new Date(now.getTime() + WIB_OFFSET_MS);
  const baseYear = wibNow.getUTCFullYear();
  const baseMonth = wibNow.getUTCMonth();
  const baseDate = wibNow.getUTCDate();

  const slots: PrimeTimeSlot[] = [];
  for (let dayOffset = 0; dayOffset <= 7 && slots.length < safeCount; dayOffset += 1) {
    const dayWib = new Date(Date.UTC(baseYear, baseMonth, baseDate + dayOffset));
    const year = dayWib.getUTCFullYear();
    const month = dayWib.getUTCMonth();
    const date = dayWib.getUTCDate();

    for (const hour of PRIME_TIME_HOURS_WIB) {
      if (slots.length >= safeCount) {
        break;
      }
      const candidateUtcMs = Date.UTC(year, month, date, hour - 7, 0, 0, 0);
      if (candidateUtcMs < minAllowedMs) {
        continue;
      }
      const iso = new Date(candidateUtcMs).toISOString();
      const dayLabel =
        dayOffset === 0
          ? "Hari ini"
          : dayOffset === 1
            ? "Besok"
            : new Intl.DateTimeFormat("id-ID", {
                day: "2-digit",
                month: "short",
                timeZone: "Asia/Jakarta",
              }).format(new Date(candidateUtcMs));

      slots.push({
        iso,
        localInputValue: toDateTimeLocalValue(iso),
        label: `${dayLabel} • ${padTwo(hour)}:00 WIB`,
      });
    }
  }

  return slots;
}
