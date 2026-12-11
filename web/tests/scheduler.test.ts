import { describe, expect, it } from "vitest";
import {
  getNextPrimeTimeSlots,
  parseDateTimeLocalToIso,
  toDateTimeLocalValue,
} from "@/lib/scheduler";

describe("web smart scheduler helpers", () => {
  it("computes upcoming WIB prime time slots with 15-minute minimum lead", () => {
    // 2026-12-11T04:50:00Z == 11:50 WIB -> 12:00 WIB is only 10m away, so skips to 18:00 WIB
    const now = new Date("2026-12-11T04:50:00.000Z");
    const slots = getNextPrimeTimeSlots(now, 3);

    expect(slots).toHaveLength(3);
    expect(slots[0].iso).toBe("2026-12-11T11:00:00.000Z"); // 18:00 WIB
    expect(slots[0].label).toContain("Hari ini");
    expect(slots[0].label).toContain("18:00 WIB");

    expect(slots[1].iso).toBe("2026-12-11T13:00:00.000Z"); // 20:00 WIB
    expect(slots[2].iso).toBe("2026-12-12T05:00:00.000Z"); // Besok 12:00 WIB
    expect(slots[2].label).toContain("Besok");
  });

  it("round-trips datetime-local input values to ISO UTC strings", () => {
    const iso = "2026-12-11T11:00:00.000Z";
    const localInput = toDateTimeLocalValue(iso);
    expect(localInput).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(parseDateTimeLocalToIso(localInput)).toBe(iso);
    expect(parseDateTimeLocalToIso("   ")).toBeNull();
    expect(toDateTimeLocalValue("invalid")).toBe("");
  });
});
