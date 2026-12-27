import SwiftUI

/// 与桌面端 `src/AppLoading.tsx` 严格同源的对称莫比乌斯闭合路径（64×40 坐标系）。
struct MobiusInfinityShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 64.0
        let sy = rect.height / 40.0
        let pt: (CGFloat, CGFloat) -> CGPoint = { x, y in
            CGPoint(x: rect.minX + x * sx, y: rect.minY + y * sy)
        }

        var path = Path()
        path.move(to: pt(32, 20))
        path.addCurve(to: pt(12.2, 8.4), control1: pt(25.5, 11.4), control2: pt(17.5, 6.8))
        path.addCurve(to: pt(4.6, 20), control1: pt(6.6, 10.1), control2: pt(4.6, 15.0))
        path.addCurve(to: pt(12.2, 31.6), control1: pt(4.6, 25.0), control2: pt(6.6, 29.9))
        path.addCurve(to: pt(32, 20), control1: pt(17.5, 33.2), control2: pt(25.5, 28.6))
        path.addCurve(to: pt(51.8, 8.4), control1: pt(38.5, 11.4), control2: pt(46.5, 6.8))
        path.addCurve(to: pt(59.4, 20), control1: pt(57.4, 10.1), control2: pt(59.4, 15.0))
        path.addCurve(to: pt(51.8, 31.6), control1: pt(59.4, 25.0), control2: pt(57.4, 29.9))
        path.addCurve(to: pt(32, 20), control1: pt(46.5, 33.2), control2: pt(38.5, 28.6))
        path.closeSubpath()
        return path
    }
}

/// 前交叉微遮罩弧（左下 → 右上），用于还原 3D 莫比乌斯交叠层次。
struct MobiusCrossShadeShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 64.0
        let sy = rect.height / 40.0
        let pt: (CGFloat, CGFloat) -> CGPoint = { x, y in
            CGPoint(x: rect.minX + x * sx, y: rect.minY + y * sy)
        }

        var path = Path()
        path.move(to: pt(26.8, 26.2))
        path.addCurve(to: pt(32, 20), control1: pt(28.7, 24.3), control2: pt(30.4, 22.1))
        path.addCurve(to: pt(37.2, 13.8), control1: pt(33.6, 17.9), control2: pt(35.3, 15.7))
        return path
    }
}

/// 跨 0/1 闭合边界的无缝描边辅助视图，避免周期末尾闪烁断帧。
private struct WrappedMobiusStroke<S: ShapeStyle>: View {
    let start: CGFloat
    let length: CGFloat
    let style: S
    let lineWidth: CGFloat

    private var normalizedStart: CGFloat {
        let r = start.truncatingRemainder(dividingBy: 1.0)
        return r < 0 ? r + 1.0 : r
    }

    var body: some View {
        let s = normalizedStart
        let end = s + length
        let strokeStyle = StrokeStyle(lineWidth: lineWidth, lineCap: .round, lineJoin: .round)

        if end <= 1.0 {
            MobiusInfinityShape()
                .trim(from: s, to: end)
                .stroke(style, style: strokeStyle)
        } else {
            ZStack {
                MobiusInfinityShape()
                    .trim(from: s, to: 1.0)
                    .stroke(style, style: strokeStyle)
                MobiusInfinityShape()
                    .trim(from: 0.0, to: end - 1.0)
                    .stroke(style, style: strokeStyle)
            }
        }
    }
}

/// 风格 C（熔岩红橙光雕玉石 ∞）品牌莫比乌斯加载图标。
struct DYWorkerLoadingIcon: View {
    var size: CGFloat = 36
    var label: String = "正在加载…"
    var decorative: Bool = true

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var breathing = false

    private static let period: TimeInterval = 1.45

    private var height: CGFloat {
        max(12, (size * 0.625).rounded())
    }

    private var trackColor: Color {
        colorScheme == .dark
            ? Color(red: 1.0, green: 214.0 / 255.0, blue: 200.0 / 255.0).opacity(0.14)
            : Color(red: 96.0 / 255.0, green: 82.0 / 255.0, blue: 76.0 / 255.0).opacity(0.16)
    }

    private var crossShadeColor: Color {
        colorScheme == .dark
            ? Color(red: 12.0 / 255.0, green: 6.0 / 255.0, blue: 8.0 / 255.0).opacity(0.34)
            : Color(red: 68.0 / 255.0, green: 28.0 / 255.0, blue: 24.0 / 255.0).opacity(0.10)
    }

    private var glowOpacity: Double {
        colorScheme == .dark ? 0.56 : 0.42
    }

    private var mainGradient: LinearGradient {
        LinearGradient(
            stops: [
                .init(color: Color(red: 0xE5 / 255.0, green: 0x19 / 255.0, blue: 0x5E / 255.0), location: 0.0),
                .init(color: Color(red: 0xFF / 255.0, green: 0x3D / 255.0, blue: 0x34 / 255.0), location: 0.48),
                .init(color: Color(red: 0xFF / 255.0, green: 0x8F / 255.0, blue: 0x14 / 255.0), location: 1.0),
            ],
            startPoint: .leading,
            endPoint: .trailing
        )
    }

    private var crestGradient: LinearGradient {
        LinearGradient(
            stops: [
                .init(color: Color(red: 0xFF / 255.0, green: 0xD2 / 255.0, blue: 0xE2 / 255.0).opacity(0.92), location: 0.0),
                .init(color: Color(red: 0xFF / 255.0, green: 0xF0 / 255.0, blue: 0xEA / 255.0).opacity(0.95), location: 0.5),
                .init(color: Color(red: 0xFF / 255.0, green: 0xE4 / 255.0, blue: 0xBA / 255.0).opacity(0.92), location: 1.0),
            ],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }

    var body: some View {
        let scale = size / 64.0
        let strokeMain = (size <= 20 ? 6.4 : 5.8) * scale
        let strokeCrest = (size <= 20 ? 1.8 : 1.55) * scale
        let showGlow = size >= 28

        Group {
            if reduceMotion {
                mobiusLayers(
                    mainStart: 0.0,
                    mainLength: 0.56,
                    crestStart: 0.12,
                    crestLength: 0.18,
                    strokeMain: strokeMain,
                    strokeCrest: strokeCrest,
                    showGlow: showGlow,
                    scale: scale,
                    motionOpacity: breathing ? 1.0 : 0.62
                )
                .onAppear {
                    withAnimation(.easeInOut(duration: 2.2).repeatForever(autoreverses: true)) {
                        breathing = true
                    }
                }
            } else {
                TimelineView(.animation) { context in
                    let raw = (context.date.timeIntervalSinceReferenceDate / Self.period)
                        .truncatingRemainder(dividingBy: 1.0)
                    let progress = CGFloat(raw < 0 ? raw + 1.0 : raw)
                    let crestStart = (progress + 0.12).truncatingRemainder(dividingBy: 1.0)
                    mobiusLayers(
                        mainStart: progress,
                        mainLength: 0.38,
                        crestStart: crestStart,
                        crestLength: 0.14,
                        strokeMain: strokeMain,
                        strokeCrest: strokeCrest,
                        showGlow: showGlow,
                        scale: scale,
                        motionOpacity: 1.0
                    )
                }
            }
        }
        .frame(width: size, height: height)
        .modifier(LoadingAccessibilityModifier(decorative: decorative, label: label))
    }

    @ViewBuilder
    private func mobiusLayers(
        mainStart: CGFloat,
        mainLength: CGFloat,
        crestStart: CGFloat,
        crestLength: CGFloat,
        strokeMain: CGFloat,
        strokeCrest: CGFloat,
        showGlow: Bool,
        scale: CGFloat,
        motionOpacity: Double
    ) -> some View {
        ZStack {
            // 1. 玉石底轨
            MobiusInfinityShape()
                .stroke(trackColor, style: StrokeStyle(lineWidth: strokeMain, lineCap: .round, lineJoin: .round))

            // 2. 中心交叉暗影层次
            MobiusCrossShadeShape()
                .stroke(crossShadeColor, style: StrokeStyle(lineWidth: strokeMain + 0.8 * scale, lineCap: .round))

            // 3. 次表面透光外晕（中等及以上尺寸启用）
            if showGlow {
                WrappedMobiusStroke(
                    start: mainStart,
                    length: mainLength,
                    style: mainGradient,
                    lineWidth: strokeMain + 1.4 * scale
                )
                .blur(radius: 2.1 * scale)
                .opacity(glowOpacity * motionOpacity)
            }

            // 4. 主熔岩红橙流光带
            WrappedMobiusStroke(
                start: mainStart,
                length: mainLength,
                style: mainGradient,
                lineWidth: strokeMain
            )
            .opacity(motionOpacity)

            // 5. 清漆玫瑰金高光棱脊
            WrappedMobiusStroke(
                start: crestStart,
                length: crestLength,
                style: crestGradient,
                lineWidth: strokeCrest
            )
            .opacity(0.92 * motionOpacity)
        }
    }
}

private struct LoadingAccessibilityModifier: ViewModifier {
    let decorative: Bool
    let label: String

    func body(content: Content) -> some View {
        if decorative {
            content.accessibilityHidden(true)
        } else {
            content.accessibilityLabel(label)
        }
    }
}

/// 垂直居中的品牌加载占位视图。
struct DYWorkerLoadingState: View {
    let label: String
    var size: CGFloat = 40

    init(_ label: String = "正在加载…", size: CGFloat = 40) {
        self.label = label
        self.size = size
    }

    var body: some View {
        VStack(spacing: 12) {
            DYWorkerLoadingIcon(size: size, decorative: true)
            Text(label)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 16)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(label)
    }
}
