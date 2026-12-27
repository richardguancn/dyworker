import { useId, type CSSProperties } from "react";

// 与风格 C（熔岩红橙光雕玉石 ∞）同源的对称莫比乌斯闭合路径
const MOBIUS_PATH =
  "M 32 20 C 25.5 11.4 17.5 6.8 12.2 8.4 C 6.6 10.1 4.6 15.0 4.6 20 C 4.6 25.0 6.6 29.9 12.2 31.6 C 17.5 33.2 25.5 28.6 32 20 C 38.5 11.4 46.5 6.8 51.8 8.4 C 57.4 10.1 59.4 15.0 59.4 20 C 59.4 25.0 57.4 29.9 51.8 31.6 C 46.5 33.2 38.5 28.6 32 20 Z";

// 前交叉微遮罩弧（左下 → 右上），用于还原 3D 莫比乌斯交叠层次
const CROSS_SHADE_PATH = "M 26.8 26.2 C 28.7 24.3 30.4 22.1 32 20 C 33.6 17.9 35.3 15.7 37.2 13.8";

export interface AppLoadingIconProps {
  /** 图标宽度（px），高度自动按 64:40 莫比乌斯黄金比例缩放 */
  size?: number;
  /** 无障碍提示文案（decorative 为 false 时生效） */
  label?: string;
  /** 外层已有文字说明时设为 true，避免重复朗读 */
  decorative?: boolean;
  className?: string;
  style?: CSSProperties;
}

export function AppLoadingIcon({
  size = 36,
  label = "正在加载…",
  decorative = false,
  className = "",
  style,
}: AppLoadingIconProps) {
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9_-]/g, "");
  const gradMainId = `dyw-mobius-grad-${uid}`;
  const gradCrestId = `dyw-mobius-crest-${uid}`;
  const glowFilterId = `dyw-mobius-glow-${uid}`;
  const height = Math.max(12, Math.round(size * 0.625));
  const showGlow = size >= 28;
  const strokeMain = size <= 20 ? 6.4 : 5.8;

  return (
    <span
      className={`app-loading-icon${className ? ` ${className}` : ""}`}
      style={{ width: size, height, ...style }}
      {...(decorative
        ? { "aria-hidden": true }
        : { role: "status", "aria-label": label })}
    >
      <svg
        className="app-loading-svg"
        viewBox="0 0 64 40"
        width={size}
        height={height}
        fill="none"
        focusable="false"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={gradMainId} x1="4" y1="20" x2="60" y2="20" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#E5195E" />
            <stop offset="48%" stopColor="#FF3D34" />
            <stop offset="100%" stopColor="#FF8F14" />
          </linearGradient>
          <linearGradient id={gradCrestId} x1="6" y1="12" x2="58" y2="28" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FFD2E2" stopOpacity="0.92" />
            <stop offset="50%" stopColor="#FFF0EA" stopOpacity="0.95" />
            <stop offset="100%" stopColor="#FFE4BA" stopOpacity="0.92" />
          </linearGradient>
          {showGlow && (
            <filter id={glowFilterId} x="-22%" y="-30%" width="144%" height="160%">
              <feGaussianBlur stdDeviation="2.1" />
            </filter>
          )}
        </defs>

        {/* 1. 玉石底轨 */}
        <path
          className="app-loading-track"
          d={MOBIUS_PATH}
          strokeWidth={strokeMain}
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* 2. 中心交叉暗影层次 */}
        <path
          className="app-loading-cross-shade"
          d={CROSS_SHADE_PATH}
          strokeWidth={strokeMain + 0.8}
          strokeLinecap="round"
        />

        {/* 3. 次表面透光外晕（中等及以上尺寸启用） */}
        {showGlow && (
          <path
            className="app-loading-glow"
            d={MOBIUS_PATH}
            pathLength={100}
            stroke={`url(#${gradMainId})`}
            strokeWidth={strokeMain + 1.4}
            strokeLinecap="round"
            strokeLinejoin="round"
            filter={`url(#${glowFilterId})`}
          />
        )}

        {/* 4. 主熔岩红橙流光带 */}
        <path
          className="app-loading-flow"
          d={MOBIUS_PATH}
          pathLength={100}
          stroke={`url(#${gradMainId})`}
          strokeWidth={strokeMain}
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* 5. 清漆玫瑰金高光棱脊 */}
        <path
          className="app-loading-crest"
          d={MOBIUS_PATH}
          pathLength={100}
          stroke={`url(#${gradCrestId})`}
          strokeWidth={size <= 20 ? 1.8 : 1.55}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

export interface ContentLoadingStateProps {
  label?: string;
  size?: number;
  compact?: boolean;
  className?: string;
}

export function ContentLoadingState({
  label = "正在加载…",
  size,
  compact = false,
  className = "",
}: ContentLoadingStateProps) {
  const iconSize = size ?? (compact ? 24 : 40);
  return (
    <div
      className={`content-loading-state${compact ? " compact" : ""}${className ? ` ${className}` : ""}`}
      role="status"
      aria-live="polite"
    >
      <AppLoadingIcon size={iconSize} decorative />
      {label ? <span className="content-loading-label">{label}</span> : null}
    </div>
  );
}
