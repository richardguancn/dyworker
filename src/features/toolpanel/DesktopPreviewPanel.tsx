import { Hand, MousePointer, Power, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, WheelEvent as ReactWheelEvent } from "react";
import type {
  IsolatedDesktopCursorState,
  IsolatedDesktopFrame,
  IsolatedDesktopHumanInput,
  IsolatedDesktopStatus,
} from "../../types";
import { cursorActionText, mapDomKeyName, mapPreviewPointToDesktop } from "./desktopPreviewUtils";

export function DesktopPreviewPanel({ active }: { active: boolean }) {
  const [status, setStatus] = useState<IsolatedDesktopStatus | null>(null);
  const [selectedSessionKey, setSelectedSessionKey] = useState<string>("");
  const [frame, setFrame] = useState<IsolatedDesktopFrame | null>(null);
  const [liveCursor, setLiveCursor] = useState<IsolatedDesktopCursorState | undefined>(undefined);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [takeoverEnabled, setTakeoverEnabled] = useState(false);
  const [cursorVisible, setCursorVisible] = useState(true);
  const [pillVisible, setPillVisible] = useState(false);
  const [quickText, setQuickText] = useState("");
  const [inputFeedback, setInputFeedback] = useState<string>("");
  const stageRef = useRef<HTMLDivElement | null>(null);
  const wheelThrottleRef = useRef<number>(0);

  const sessions = status?.sessions || [];
  const effectiveSessionKey = selectedSessionKey && sessions.some((s) => s.sessionKey === selectedSessionKey)
    ? selectedSessionKey
    : (sessions[0]?.sessionKey || "");
  const activeSessionSnapshot = sessions.find((s) => s.sessionKey === effectiveSessionKey);

  const refreshStatus = useCallback(async () => {
    if (!window.dyworker?.getIsolatedDesktopStatus) return null;
    setLoadingStatus(true);
    try {
      const next = await window.dyworker.getIsolatedDesktopStatus();
      setStatus(next);
      if (typeof next.aiCursorOverlay === "boolean") {
        setCursorVisible(next.aiCursorOverlay);
      }
      if (next.sessions?.[0]?.lastCursor) {
        setLiveCursor(next.sessions[0].lastCursor);
      }
      return next;
    } catch (error: any) {
      setStatus({ ok: false, error: error instanceof Error ? error.message : String(error) });
      return null;
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  const captureFrame = useCallback(async (sessionKey?: string) => {
    if (!window.dyworker?.captureIsolatedDesktopFrame) return;
    setCapturing(true);
    try {
      const nextFrame = await window.dyworker.captureIsolatedDesktopFrame({
        sessionKey: sessionKey || effectiveSessionKey || undefined,
        maxDimension: 1280,
      });
      if (nextFrame.ok && nextFrame.dataUrl) {
        setFrame(nextFrame);
        if (nextFrame.cursor) setLiveCursor(nextFrame.cursor);
      } else if (!nextFrame.ok && nextFrame.message) {
        setInputFeedback(nextFrame.message);
      }
    } catch (error: any) {
      setInputFeedback(error instanceof Error ? error.message : String(error));
    } finally {
      setCapturing(false);
    }
  }, [effectiveSessionKey]);

  useEffect(() => {
    if (!active) return;
    void refreshStatus().then((next) => {
      const key = next?.sessions?.[0]?.sessionKey;
      if (key) void captureFrame(key);
    });
  }, [active, refreshStatus, captureFrame]);

  useEffect(() => {
    const unsubscribe = window.dyworker?.onIsolatedDesktopState?.((ev) => {
      if (ev.cursor) setLiveCursor(ev.cursor);
      void refreshStatus();
      if (active && (ev.type === "app_launched" || ev.type === "action" || ev.type === "created")) {
        void captureFrame(ev.sessionKey);
      }
      if (ev.type === "stopped" && ev.sessionKey === effectiveSessionKey) {
        setFrame(null);
        setLiveCursor(undefined);
      }
    });
    return () => unsubscribe?.();
  }, [active, effectiveSessionKey, refreshStatus, captureFrame]);

  // 仅在接管交互模式下保持轻量画面同步；切走标签、关闭面板或未开启接管时零轮询
  useEffect(() => {
    if (!active || !takeoverEnabled || !effectiveSessionKey) return;
    const timer = setInterval(() => {
      void captureFrame(effectiveSessionKey);
    }, 2000);
    return () => clearInterval(timer);
  }, [active, takeoverEnabled, effectiveSessionKey, captureFrame]);

  const sendInput = useCallback(async (input: IsolatedDesktopHumanInput) => {
    if (!effectiveSessionKey || !window.dyworker?.sendIsolatedDesktopInput) return;
    try {
      const res = await window.dyworker.sendIsolatedDesktopInput({
        sessionKey: effectiveSessionKey,
        input,
      });
      if (!res.ok && res.message) {
        setInputFeedback(res.message);
      } else {
        setInputFeedback("");
        setTimeout(() => {
          void captureFrame(effectiveSessionKey);
        }, 120);
      }
    } catch (error: any) {
      setInputFeedback(error instanceof Error ? error.message : String(error));
    }
  }, [effectiveSessionKey, captureFrame]);

  const handleStageClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!takeoverEnabled || !stageRef.current || !frame?.width || !frame?.height) return;
    stageRef.current.focus();
    const pt = mapPreviewPointToDesktop(
      event.clientX,
      event.clientY,
      stageRef.current.getBoundingClientRect(),
      frame.width,
      frame.height,
    );
    if (!pt) return;
    const button = event.button === 2 ? "right" : event.button === 1 ? "middle" : "left";
    const count = event.detail >= 2 ? 2 : 1;
    void sendInput({ type: "click", x: pt.x, y: pt.y, button, count });
  };

  const handleStageContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!takeoverEnabled || !stageRef.current || !frame?.width || !frame?.height) return;
    event.preventDefault();
    const pt = mapPreviewPointToDesktop(
      event.clientX,
      event.clientY,
      stageRef.current.getBoundingClientRect(),
      frame.width,
      frame.height,
    );
    if (!pt) return;
    void sendInput({ type: "click", x: pt.x, y: pt.y, button: "right", count: 1 });
  };

  const handleStageWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (!takeoverEnabled || !stageRef.current || !frame?.width || !frame?.height) return;
    const now = Date.now();
    if (now - wheelThrottleRef.current < 160) return;
    wheelThrottleRef.current = now;
    const pt = mapPreviewPointToDesktop(
      event.clientX,
      event.clientY,
      stageRef.current.getBoundingClientRect(),
      frame.width,
      frame.height,
    );
    if (!pt) return;
    const direction = Math.abs(event.deltaY) >= Math.abs(event.deltaX)
      ? (event.deltaY > 0 ? "down" : "up")
      : (event.deltaX > 0 ? "right" : "left");
    void sendInput({ type: "scroll", x: pt.x, y: pt.y, direction, amount: 3 });
  };

  const handleStageKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!takeoverEnabled || !effectiveSessionKey) return;
    if (event.nativeEvent.isComposing) return;
    if (["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();

    const modifiers: string[] = [];
    if (event.ctrlKey) modifiers.push("ctrl");
    if (event.altKey) modifiers.push("alt");
    if (event.metaKey) modifiers.push("super");
    if (event.shiftKey && event.key.length > 1) modifiers.push("shift");

    if (modifiers.length === 0 && event.key.length === 1) {
      void sendInput({ type: "type", text: event.key });
      return;
    }
    void sendInput({ type: "key", key: mapDomKeyName(event.key), modifiers });
  };

  const handleSendQuickText = () => {
    const text = quickText;
    if (!text) return;
    setQuickText("");
    void sendInput({ type: "type", text });
  };

  const handleToggleCursorVisible = async () => {
    const next = !cursorVisible;
    setCursorVisible(next);
    await window.dyworker?.setAiCursorOverlay?.({ enabled: next }).catch(() => {});
  };

  const handleStopSession = async () => {
    if (!effectiveSessionKey || !window.dyworker?.stopIsolatedDesktopSession) return;
    await window.dyworker.stopIsolatedDesktopSession({ sessionKey: effectiveSessionKey });
    setTakeoverEnabled(false);
    setFrame(null);
    setLiveCursor(undefined);
    await refreshStatus();
  };

  const desktopW = frame?.width || 1440;
  const desktopH = frame?.height || 900;
  const displayedCursor = liveCursor ?? activeSessionSnapshot?.lastCursor ?? frame?.cursor;
  useEffect(() => {
    if (!displayedCursor?.timestamp) {
      setPillVisible(false);
      return;
    }
    setPillVisible(true);
    const timer = setTimeout(() => {
      setPillVisible(false);
    }, 1800);
    return () => clearTimeout(timer);
  }, [displayedCursor?.timestamp]);

  const cursorSpaceW = displayedCursor?.screenWidth || frame?.screenWidth || desktopW;
  const cursorSpaceH = displayedCursor?.screenHeight || frame?.screenHeight || desktopH;
  const cursorLeftPct = displayedCursor ? Math.max(0, Math.min(100, (displayedCursor.x / cursorSpaceW) * 100)) : 0;
  const cursorTopPct = displayedCursor ? Math.max(0, Math.min(100, (displayedCursor.y / cursorSpaceH) * 100)) : 0;
  const dragToPct = displayedCursor && typeof displayedCursor.toX === "number" && typeof displayedCursor.toY === "number"
    ? {
        x: Math.max(0, Math.min(100, (displayedCursor.toX / cursorSpaceW) * 100)),
        y: Math.max(0, Math.min(100, (displayedCursor.toY / cursorSpaceH) * 100)),
      }
    : null;

  return (
    <section className="desktop-preview-panel" aria-label="隔离桌面预览">
      <header className="desktop-preview-toolbar">
        <div className="desktop-preview-meta">
          <span className={`desktop-backend-badge ${status?.available ? "ready" : "offline"}`}>
            {activeSessionSnapshot
              ? `${activeSessionSnapshot.backend} (${activeSessionSnapshot.display})`
              : (status?.available ? `就绪 · ${status.backend}` : "未启用隔离后端")}
          </span>
          {sessions.length > 1 && (
            <select
              className="desktop-session-select"
              value={effectiveSessionKey}
              aria-label="切换隔离会话"
              onChange={(e) => {
                setSelectedSessionKey(e.target.value);
                void captureFrame(e.target.value);
              }}
            >
              {sessions.map((s) => (
                <option key={s.sessionKey} value={s.sessionKey}>
                  {s.launchedApps[0] || s.display} ({s.backend})
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="desktop-preview-actions">
          <button
            type="button"
            className={`desktop-tool-btn${cursorVisible ? " active" : ""}`}
            onClick={() => void handleToggleCursorVisible()}
            title="显示或隐藏 AI 操作鼠标轨迹"
            aria-pressed={cursorVisible}
          >
            <MousePointer size={14} />
            <span>AI 光标</span>
          </button>
          <button
            type="button"
            className={`desktop-tool-btn${takeoverEnabled ? " active takeover" : ""}`}
            disabled={!effectiveSessionKey}
            onClick={() => setTakeoverEnabled((v) => !v)}
            title="开启后可直接在画面里点击、右键或输入文字接管应用（如人工过验证码/登录）"
            aria-pressed={takeoverEnabled}
          >
            <Hand size={14} />
            <span>{takeoverEnabled ? "正在接管" : "接管操控"}</span>
          </button>
          <button
            type="button"
            className="desktop-tool-btn"
            disabled={!effectiveSessionKey || capturing}
            onClick={() => void captureFrame()}
            title="立即刷新隔离桌面画面"
          >
            <RefreshCw size={14} className={capturing ? "spin" : ""} />
          </button>
          {effectiveSessionKey && (
            <button
              type="button"
              className="desktop-tool-btn danger"
              onClick={() => void handleStopSession()}
              title="停止并销毁当前隔离桌面会话"
            >
              <Power size={14} />
            </button>
          )}
        </div>
      </header>

      {inputFeedback && (
        <div className="desktop-preview-notice" role="status">
          {inputFeedback}
        </div>
      )}

      <div className="desktop-preview-viewport">
        {!effectiveSessionKey ? (
          <div className="desktop-preview-empty">
            <strong>{status?.available ? "暂无运行中的隔离桌面会话" : "当前环境未开启隔离桌面后端"}</strong>
            <p>
              {status?.available
                ? "当助手通过 launch_isolated_app 启动隔离桌面应用时，将在此实时显示独立桌面画面，并可随时人工点击接管。"
                : (status?.reason || "Linux 请安装 xvfb/openbox；macOS 请安装 Lume 或启动 Docker Desktop；Windows 请开启 Windows Sandbox 或启动 Docker Desktop。")}
            </p>
            <button
              type="button"
              className="desktop-tool-btn"
              disabled={loadingStatus}
              onClick={() => void refreshStatus()}
            >
              <RefreshCw size={14} className={loadingStatus ? "spin" : ""} />
              <span>{loadingStatus ? "检测中…" : "重新检测环境"}</span>
            </button>
          </div>
        ) : !frame?.dataUrl ? (
          <div className="desktop-preview-empty">
            <strong>隔离桌面会话已就绪（{activeSessionSnapshot?.display}）</strong>
            <p>{activeSessionSnapshot?.launchedApps?.length ? `已启动：${activeSessionSnapshot.launchedApps.join("、")}` : "正在等待首个渲染画面…"}</p>
            <button type="button" className="desktop-tool-btn" disabled={capturing} onClick={() => void captureFrame()}>
              <RefreshCw size={14} className={capturing ? "spin" : ""} />
              <span>抓取当前画面</span>
            </button>
          </div>
        ) : (
          <div
            ref={stageRef}
            tabIndex={0}
            className={`desktop-preview-stage${takeoverEnabled ? " takeover" : ""}`}
            style={{ aspectRatio: `${desktopW} / ${desktopH}` }}
            onClick={handleStageClick}
            onContextMenu={handleStageContextMenu}
            onWheel={handleStageWheel}
            onKeyDown={handleStageKeyDown}
            aria-label="隔离桌面实时画面"
          >
            <img src={frame.dataUrl} alt="隔离桌面画面" draggable={false} />
            {cursorVisible && displayedCursor && (
              <div className="desktop-cursor-layer" aria-hidden="true">
                {dragToPct && (
                  <svg className="desktop-cursor-drag-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
                    <line
                      x1={cursorLeftPct}
                      y1={cursorTopPct}
                      x2={dragToPct.x}
                      y2={dragToPct.y}
                      stroke="#3b82f6"
                      strokeWidth="0.6"
                      strokeDasharray="1.5 1.2"
                    />
                  </svg>
                )}
                <div
                  className="desktop-cursor-marker"
                  style={{ left: `${cursorLeftPct}%`, top: `${cursorTopPct}%` }}
                >
                  {displayedCursor.action !== "move" && (
                    <span key={displayedCursor.timestamp} className="desktop-cursor-ripple" />
                  )}
                  <svg className="desktop-cursor-pointer" width="22" height="22" viewBox="0 0 24 24" fill="none">
                    <path
                      d="M5 3L19 11.5L12.6 13.4L9.7 19.5L5 3Z"
                      fill="#3b82f6"
                      stroke="#ffffff"
                      strokeWidth="1.8"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span className={`desktop-cursor-pill${pillVisible ? " visible" : ""}`}>
                    {cursorActionText(displayedCursor)}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {effectiveSessionKey && (
        <footer className="desktop-preview-inputbar">
          <input
            type="text"
            value={quickText}
            onChange={(e) => setQuickText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleSendQuickText();
              }
            }}
            placeholder="向隔离桌面输入文字并回车发送（支持中文 / 登录密码 / 验证码）…"
          />
          <button type="button" className="desktop-tool-btn" onClick={handleSendQuickText} disabled={!quickText}>
            输入
          </button>
          <button type="button" className="desktop-tool-btn" onClick={() => void sendInput({ type: "key", key: "Return" })}>
            Enter
          </button>
          <button type="button" className="desktop-tool-btn" onClick={() => void sendInput({ type: "key", key: "Tab" })}>
            Tab
          </button>
          <button type="button" className="desktop-tool-btn" onClick={() => void sendInput({ type: "key", key: "Escape" })}>
            Esc
          </button>
        </footer>
      )}
    </section>
  );
}
