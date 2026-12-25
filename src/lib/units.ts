import type { AppState, Conversion } from "../types";

export function unitById(state: AppState, id: string) {
  return state.units.find((u) => u.id === id);
}

export function unitCode(state: AppState, id: string) {
  return unitById(state, id)?.code ?? "—";
}

function edgesFor(conversions: Conversion[], itemId?: string) {
  const list = conversions.filter((c) => !c.itemId || c.itemId === itemId);
  const out: { from: string; to: string; factor: number }[] = [];
  for (const c of list) {
    out.push({ from: c.fromUnitId, to: c.toUnitId, factor: c.factor });
    if (c.factor)
      out.push({ from: c.toUnitId, to: c.fromUnitId, factor: 1 / c.factor });
  }
  return out;
}

export function convertQty(
  state: AppState,
  qty: number,
  fromUnitId: string,
  toUnitId: string,
  itemId?: string,
): number | null {
  if (fromUnitId === toUnitId) return qty;
  const edges = edgesFor(state.conversions, itemId);
  const queue: { id: string; factor: number }[] = [
    { id: fromUnitId, factor: 1 },
  ];
  const seen = new Set<string>([fromUnitId]);
  while (queue.length) {
    const cur = queue.shift()!;
    for (const e of edges) {
      if (e.from !== cur.id || seen.has(e.to)) continue;
      const next = cur.factor * e.factor;
      if (e.to === toUnitId) return qty * next;
      seen.add(e.to);
      queue.push({ id: e.to, factor: next });
    }
  }
  return null;
}

export function convertToKg(
  state: AppState,
  qty: number,
  unitId: string,
  itemId?: string,
): number | null {
  const kgUnitId = state.units.find(
    (unit) => unit.code.toUpperCase() === "KG",
  )?.id;
  if (!kgUnitId) return null;

  // Prefer configured conversions, including item-specific densities.
  const converted = convertQty(state, qty, unitId, kgUnitId, itemId);
  if (converted != null) return converted;

  // Cooked liquid recipes (for example, sambar) can use the common kitchen
  // estimate 1 L ≈ 1 kg. This is a fallback only; known densities should be
  // represented by explicit unit conversions.
  const sourceUnit = state.units.find((unit) => unit.id === unitId);
  if (sourceUnit?.kind !== "volume") return null;
  const code = sourceUnit.code.toUpperCase();
  if (["L", "LTR", "LITRE", "LITER"].includes(code)) return qty;
  if (["ML", "MILLILITRE", "MILLILITER"].includes(code)) return qty / 1000;
  return null;
}

export function fmtQty(n: number, digits = 3) {
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-IN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  });
}

export function fmtMoney(n: number, digits = 2) {
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}
