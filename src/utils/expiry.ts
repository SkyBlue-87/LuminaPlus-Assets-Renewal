import type { NodeInfo } from "@/types/cfsm";

export interface ExpiryOverride {
  /** 仅在管理台的真实到期日仍是此值时覆盖。管理台续期/自动续期优先。 */
  base: string;
  date: string;
}

export type ExpiryOverrides = Record<string, ExpiryOverride>;

export function isExpiryDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(time) && time > 0 && new Date(time).toISOString().slice(0, 10) === value;
}

export function readExpiryOverrides(settings?: Record<string, unknown>): ExpiryOverrides {
  const raw = settings?.renewalDates;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: ExpiryOverrides = Object.create(null);
  for (const [id, entry] of Object.entries(raw)) {
    if (!id || !entry || typeof entry !== "object") continue;
    const { base, date } = entry as Partial<ExpiryOverride>;
    if (isExpiryDate(base) && isExpiryDate(date) && date !== base) result[id] = { base, date };
  }
  return result;
}

/** 不修改原始节点，也不让旧的主题日期盖过后台的后续更新。 */
export function withExpiry(node: NodeInfo, overrides: ExpiryOverrides): NodeInfo {
  const record = overrides[node.uuid];
  if (!record || node.hidden || record.base !== node.expired_at) return node;
  return { ...node, expired_at: record.date, originalExpiry: record.base };
}
