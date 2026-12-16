import { z } from "zod";
import { withExclusiveThemeWrite } from "@/hooks/useSiteThemeOptions";
import {
  getServerApiBase, getServerDetail, getSiteConfig, rememberConfirmedThemeOptions,
} from "@/services/api";
import { getJwtToken, getPrimaryApiBase, hasMultipleApiBases } from "@/services/cfsm/config";
import { ApiRequestError, cfsmPost } from "@/services/cfsm/http";
import { queryClient } from "@/services/queryClient";
import { applyConfirmedExpiry } from "@/services/wsStore";
import type { PublicConfig } from "@/types/cfsm";
import { isExpiryDate, readExpiryOverrides } from "@/utils/expiry";

export type ExpiryMode = "theme" | "server";

interface Edit {
  uuid: string;
  baseDate: string;
  currentDate: string;
  date: string;
  mode: ExpiryMode;
}

const optionsReceipt = z.object({
  success: z.literal(true),
  theme_options: z.record(z.string(), z.unknown()),
});
const serverReceipt = z.object({
  success: z.literal(true), id: z.string(), expire_date: z.string(),
});

export function isSingleOriginSite() {
  return !hasMultipleApiBases() && getPrimaryApiBase() === window.location.origin;
}

export function expiryErrorText(error: unknown) {
  if (error instanceof ApiRequestError) {
    if (error.status === 401) return "登录已失效，请重新登录后再试。";
    if (error.status === 403) return "站点验证未通过，请完成验证后再试。";
    if (error.status === 412) return "后台日期已变更，请刷新核对后再改。";
    return "后端未确认保存，请刷新核对。";
  }
  if (error instanceof Error && /^[一-龥]/.test(error.message)) return error.message;
  return "未能确认保存结果，请检查连接并刷新核对。";
}

/** 模式是用户在提交前看到的模式，失败时绝不静默换成另一种保存。 */
export async function saveExpiryDate({ uuid, baseDate, currentDate, date, mode }: Edit) {
  if (!isExpiryDate(date) || !isExpiryDate(baseDate) || !isExpiryDate(currentDate)) {
    throw new Error("请填写有效日期（年-月-日）。");
  }
  if (date === currentDate && !(mode === "server" && currentDate !== baseDate)) {
    throw new Error("请选择新的到期日。");
  }
  if (!getJwtToken()) throw new Error("请先登录站长账号。");
  if (!isSingleOriginSite() || !uuid || getServerApiBase(uuid) !== getPrimaryApiBase()) {
    throw new Error("仅支持单站同源的已确认节点。");
  }

  const submit = async () => {
    const config = await getSiteConfig();
    if (!config.authorization || !getJwtToken()) throw new Error("请先登录站长账号。");
    if ((mode === "server") !== config.theme_expiry_update) {
      throw new Error("后端支持的保存方式已变化，请刷新后确认。");
    }
    const server = await getServerDetail(uuid);
    if (server.id !== uuid || server.expire_date !== baseDate) {
      throw new Error("管理台日期已变更，请刷新核对后再改。");
    }
    if (!getJwtToken()) throw new Error("登录已失效，请重新登录后再试。");

    if (mode === "server") {
      // 只有配套、明确声明支持的 CFSM 扩展可用。拒绝用公开快照拼装全量管理请求。
      if (date === baseDate) throw new Error("这是管理台原日期，请选择新的服务器到期日。");
      const receipt = await cfsmPost("/api/theme_expiry", {
        id: uuid, expected_expire_date: baseDate, expire_date: date,
      }, serverReceipt);
      if (receipt.id !== uuid || receipt.expire_date !== date) {
        throw new Error("服务器回执不匹配，请刷新核对。");
      }
      const checked = await getServerDetail(uuid);
      if (checked.id !== uuid || checked.expire_date !== date) {
        throw new Error("提交已受理，但回读日期尚未一致，请刷新核对。");
      }
      applyConfirmedExpiry(uuid, baseDate, checked.expire_date);
      void queryClient.invalidateQueries({ queryKey: ["theme-manage", "node-meta"] });
      return;
    }

    // theme_options 在公开站点可能对访客可见，禁止将隐藏节点写入此配置。
    if (String(server.is_hidden) === "1") throw new Error("隐藏节点不能写入公开主题配置。");
    const site = config.theme_options;
    const cached = queryClient.getQueryData<PublicConfig>(["public"])?.theme_settings;
    if (cached && JSON.stringify(cached) !== JSON.stringify(site)) {
      throw new Error("站点配置已变化或仍在同步，请刷新核对后再保存。");
    }
    const overrides = readExpiryOverrides(site);
    const prior = overrides[uuid];
    if ((prior?.base === baseDate ? prior.date : baseDate) !== currentDate) {
      throw new Error("主题到期日已变化，请刷新核对后再改。");
    }
    if (date === baseDate) delete overrides[uuid];
    else overrides[uuid] = { base: baseDate, date };

    // 保留其余站点配置，不把本机未提交的设置一起发布。
    const expected = { ...site, renewalDates: overrides };
    const response = await cfsmPost("/api/theme_options", { theme_options: expected }, optionsReceipt);
    const accepted = (settings: Record<string, unknown>) => {
      const value = readExpiryOverrides(settings)[uuid];
      return date === baseDate
        ? !value && Object.hasOwn(settings, "renewalDates")
        : value?.base === baseDate && value.date === date;
    };
    if (!accepted(response.theme_options)) throw new Error("主题配置回执不匹配，请刷新核对。");
    const checked = await getSiteConfig();
    if (!checked.authorization || !accepted(checked.theme_options)) {
      throw new Error("主题日期已提交，站点回读尚未确认，请稍后刷新核对。");
    }
    rememberConfirmedThemeOptions(checked.theme_options);
    await queryClient.cancelQueries({ queryKey: ["public"], exact: true });
    queryClient.setQueryData<PublicConfig>(["public"], (old) =>
      old ? { ...old, theme_settings: checked.theme_options } : old,
    );
  };
  return mode === "theme" ? withExclusiveThemeWrite(submit) : submit();
}
