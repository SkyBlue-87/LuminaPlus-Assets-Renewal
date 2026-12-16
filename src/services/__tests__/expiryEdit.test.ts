// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSiteThemeOptions, resetSiteThemeSyncForTest } from "@/hooks/useSiteThemeOptions";
import { getServersSnapshot, resetRecentThemeOptionsWrite } from "@/services/api";
import { JWT_STORAGE_KEY, resetApiBaseCache } from "@/services/cfsm/config";
import { toNodeInfo } from "@/services/cfsm/mappers";
import { expiryErrorText, saveExpiryDate } from "@/services/expiryEdit";
import { queryClient } from "@/services/queryClient";
import { CfsmServerSchema } from "@/types/cfsm";
import { isExpiryDate, readExpiryOverrides, withExpiry } from "@/utils/expiry";
import { EMPTY_PING_LINE_OVERRIDES_BY_NODE } from "@/utils/pingLineOverrides";

const id = "00000000-0000-4000-8000-000000000001";
const original = "2028-02-28";
const next = "2028-02-29";
const themeEdit = {
  uuid: id, baseDate: original, currentDate: original, date: next, mode: "theme",
} as const;
const serverEdit = { ...themeEdit, mode: "server" } as const;
const otherDate = { base: "2028-05-01", date: "2028-06-01" };
const options = { costPremiums: { [id]: 50 }, renewalDates: { other: otherDate }, palette: "custom" };

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

function installSite({
  patched = false, admin = true, hidden = false, stale = false, rejected = false,
  initialDate = original, badReceipt = false, initialOptions = options as Record<string, unknown>,
} = {}) {
  let settings = structuredClone(initialOptions);
  let expiry = initialDate;
  const calls: string[] = [];
  const writes: unknown[] = [];
  const server = () => ({ id, expire_date: expiry, is_hidden: hidden ? "1" : "0" });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const target = new URL(url);
    const method = init?.method ?? "GET";
    calls.push(method + " " + target.pathname);
    if (target.origin !== window.location.origin) throw new Error("Unexpected origin");
    if (method === "GET") {
      if (target.pathname === "/api/servers") return response({ servers: [server()] });
      if (target.pathname === "/api/config") return response({
        authorization: admin, theme_options: settings,
        ...(patched ? { theme_expiry_update: true } : {}),
      });
      if (target.pathname === "/api/server" && target.searchParams.get("id") === id) {
        return response(server());
      }
    } else if (method === "POST") {
      const payload = JSON.parse(String(init?.body));
      writes.push(payload);
      if (rejected) return response({ error: "expiryChanged", code: 412 }, 412);
      if (target.pathname === "/api/theme_options" && !patched) {
        if (!stale) settings = payload.theme_options;
        return response({ success: true, theme_options: badReceipt ? {} : payload.theme_options });
      }
      if (target.pathname === "/api/theme_expiry" && patched) {
        if (!stale) expiry = payload.expire_date;
        return response({ success: true, id: badReceipt ? "other" : id, expire_date: payload.expire_date });
      }
    }
    throw new Error("Unexpected request " + method + " " + target.pathname);
  }));
  return { calls, writes, date: () => expiry, options: () => settings };
}

beforeEach(() => {
  resetApiBaseCache();
  window.localStorage.clear();
  window.localStorage.setItem(JWT_STORAGE_KEY, "test-only");
});

afterEach(() => {
  vi.unstubAllGlobals();
  queryClient.clear();
  resetRecentThemeOptionsWrite();
  resetSiteThemeSyncForTest();
  window.localStorage.clear();
  document.querySelector('meta[name="apiBase"]')?.remove();
  resetApiBaseCache();
});

describe("renewal dates on a stock CFSM installation", () => {
  it("changes only the selected theme override, keeps the premium and reads config back", async () => {
    const site = installSite();
    await getServersSnapshot();
    await saveExpiryDate(themeEdit);
    expect(site.writes).toEqual([{
      theme_options: { ...options, renewalDates: { other: otherDate, [id]: { base: original, date: next } } },
    }]);
    expect(site.date()).toBe(original);
    expect(site.calls.slice(-2)).toEqual(["POST /api/theme_options", "GET /api/config"]);
    await saveExpiryDate({ ...themeEdit, currentDate: next, date: original });
    expect(site.options()).toEqual(options);
    expect(site.date()).toBe(original);
  });

  it("keeps site dates when a later premium edit is synced and ignores local date injection", () => {
    const saved = buildSiteThemeOptions({
      siteSettings: options, localSettings: { costPremiums: { [id]: 70 }, renewalDates: {} },
      preferredAppearance: undefined, localLineOverrides: EMPTY_PING_LINE_OVERRIDES_BY_NODE,
    });
    expect(saved.renewalDates).toEqual(options.renewalDates);
    expect(saved.costPremiums).toEqual({ [id]: { amount: 70 } });
  });

  it("makes outdated overrides inert without mutating the actual node or exposing hidden ones", () => {
    const node = toNodeInfo(CfsmServerSchema.parse({ id, expire_date: original }));
    const map = readExpiryOverrides({ renewalDates: { [id]: { base: original, date: next } } });
    expect(withExpiry(node, map)).toMatchObject({ originalExpiry: original, expired_at: next });
    expect(node.expired_at).toBe(original);
    const newer = { ...node, expired_at: "2029-02-28" };
    expect(withExpiry(newer, map)).toBe(newer);
    const hidden = { ...node, hidden: true };
    expect(withExpiry(hidden, map)).toBe(hidden);
  });

  it("checks real calendar days, including leap days, without a timezone conversion", () => {
    expect(isExpiryDate(next)).toBe(true);
    for (const candidate of ["2029-02-29", "2028-02-30", "2028-01-01T00:00:00Z", "1970-01-01", ""]) {
      expect(isExpiryDate(candidate)).toBe(false);
    }
  });

  it.each([
    ["hidden node", { hidden: true }, /隐藏节点/],
    ["expired session", { admin: false }, /登录/],
    ["date changed in admin", { initialDate: "2028-03-01" }, /管理台日期已变更/],
    ["changed backend capability", { patched: true }, /保存方式已变化/],
    ["newer override", { initialOptions: { renewalDates: { [id]: { base: original, date: next } } } }, /主题到期日已变化/],
  ] as const)("refuses to write for %s", async (_name, flags, expected) => {
    const site = installSite(flags);
    await getServersSnapshot();
    await expect(saveExpiryDate(themeEdit)).rejects.toThrow(expected);
    expect(site.writes).toHaveLength(0);
  });

  it("requires the same-origin server list, a session and no pending theme edits", async () => {
    const site = installSite();
    await getServersSnapshot();
    await expect(saveExpiryDate({ ...themeEdit, uuid: "unknown" })).rejects.toThrow(/同源/);
    window.localStorage.setItem("cfsm-luminaplus:site-sync-pending", "1");
    await expect(saveExpiryDate(themeEdit)).rejects.toThrow(/同步/);
    window.localStorage.clear();
    await expect(saveExpiryDate(themeEdit)).rejects.toThrow(/登录/);
    window.localStorage.setItem(JWT_STORAGE_KEY, "test-only");
    document.head.innerHTML = '<meta name="apiBase" content="https://other.example.test">';
    resetApiBaseCache();
    await expect(saveExpiryDate(themeEdit)).rejects.toThrow(/同源/);
    expect(site.writes).toHaveLength(0);
  });

  it.each([
    [{ stale: true }, /回读尚未确认/],
    [{ badReceipt: true }, /回执不匹配/],
  ] as const)("checks theme receipts and independent reads (%j)", async (flags, message) => {
    const site = installSite(flags);
    await getServersSnapshot();
    await expect(saveExpiryDate(themeEdit)).rejects.toThrow(message);
    expect(site.writes).toHaveLength(1);
    expect(site.date()).toBe(original);
  });
});

describe("renewal dates with the optional CFSM extension", () => {
  it("sends just the node ID, expected date and new date, then reads the same node again", async () => {
    const site = installSite({ patched: true });
    await getServersSnapshot();
    await saveExpiryDate(serverEdit);
    expect(site.writes).toEqual([{ id, expected_expire_date: original, expire_date: next }]);
    expect(site.calls.slice(-3)).toEqual(["GET /api/server", "POST /api/theme_expiry", "GET /api/server"]);
    expect(site.options()).toEqual(options);
    expect(site.date()).toBe(next);
  });

  it.each([
    [{ stale: true }, /回读日期尚未一致/],
    [{ badReceipt: true }, /回执不匹配/],
    [{ rejected: true }, /后台日期已变更/],
  ] as const)("never falls back to a theme write when confirmation fails (%j)", async (flags, message) => {
    const site = installSite({ patched: true, ...flags });
    await getServersSnapshot();
    const result = await saveExpiryDate(serverEdit).then(() => "unexpected success", expiryErrorText);
    expect(result).toMatch(message);
    expect(site.calls.filter((call) => call.startsWith("POST"))).toEqual(["POST /api/theme_expiry"]);
    expect(site.options()).toEqual(options);
  });
});
