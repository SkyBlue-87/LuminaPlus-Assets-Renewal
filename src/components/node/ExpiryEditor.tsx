import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { expiryErrorText, isSingleOriginSite, saveExpiryDate, type ExpiryMode } from "@/services/expiryEdit";
import { isExpiryDate } from "@/utils/expiry";

interface Props {
  item: { uuid: string; name: string; date: string; baseDate: string; hidden: boolean };
  onSaved: (message: string) => void;
}

/** 放在列表父级，最后一个提醒保存后行会卸载，回执仍然可见。 */
export function useExpiryNotice() {
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  return { notice, setNotice };
}

export function ExpiryEditor({ item, onSaved }: Props) {
  const { data: me } = useAuth();
  const [mode, setMode] = useState<ExpiryMode | null>(null);
  const [date, setDate] = useState(item.date);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const server = me?.canUpdateExpiry === true;
  if (!mode) {
    if (!me?.logged_in || !isSingleOriginSite() || (!server && item.hidden)) return null;
    if (!isExpiryDate(item.baseDate)) return null; // 不截断旧后端可能带时分秒的时间戳。
    return (
      <button type="button" className="expiry-edit-link" aria-label={`修改 ${item.name} 的到期日`}
        onClick={() => {
          setDate(item.date);
          setError("");
          setMode(server ? "server" : "theme");
        }}>
        改到期日
      </button>
    );
  }

  const confirm = async () => {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await saveExpiryDate({
        uuid: item.uuid, currentDate: item.date, baseDate: item.baseDate, date, mode,
      });
      setMode(null);
      onSaved(mode === "server"
        ? `${item.name} · 服务器到期日已更新为 ${date}`
        : `${item.name} · 主题日期已更新为 ${date}，管理台未改`);
    } catch (reason) {
      setError(expiryErrorText(reason));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="expiry-editor" role="group" aria-label={`${item.name} 的到期日`}>
      <p>{mode === "server"
        ? "仅更新探针管理台的到期日，不向商家续费。"
        : "仅用于主题提醒与资产显示，不改管理台，不向商家续费。站点访客可看到该日期。"}</p>
      <div className="expiry-editor-controls">
        <input
          type="date" aria-label={`${item.name} 的新到期日`}
          min="1970-01-02" max="9999-12-31" value={date}
          disabled={pending} required
          onChange={(event) => { setDate(event.target.value); setError(""); }}
          onKeyDown={(event) => { if (event.key === "Enter") void confirm(); }}
        />
        <button type="button" disabled={pending || !isExpiryDate(date) ||
          (mode === "server" ? date === item.baseDate : date === item.date)}
          className="expiry-edit-link" onClick={() => void confirm()}>
          {pending ? "核对中…" : mode === "server" ? "更新服务器到期日" : "保存主题日期"}
        </button>
        <button type="button" disabled={pending} onClick={() => setMode(null)}>取消</button>
      </div>
      {mode === "theme" && item.date !== item.baseDate && (
        <button type="button" className="expiry-edit-link" disabled={pending}
          onClick={() => setDate(item.baseDate)}>填回管理台日期 {item.baseDate}</button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
