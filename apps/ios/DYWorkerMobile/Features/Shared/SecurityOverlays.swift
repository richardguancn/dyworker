import SwiftUI

/// 锁屏或切后台时全屏遮挡内容，防止任务切换器截屏泄漏正文。
struct PrivacyCurtainOverlay: View {
    var body: some View {
        ZStack {
            Rectangle()
                .fill(.ultraThickMaterial)
                .ignoresSafeArea()
            VStack(spacing: 14) {
                ZStack(alignment: .bottomTrailing) {
                    Image("BrandLogo")
                        .resizable()
                        .interpolation(.high)
                        .frame(width: 68, height: 68)
                        .shadow(color: .black.opacity(0.18), radius: 10, y: 4)
                    Image(systemName: "lock.shield.fill")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(.white)
                        .padding(5)
                        .background(Color.accentColor, in: Circle())
                        .overlay(
                            Circle()
                                .strokeBorder(Color(.systemBackground).opacity(0.9), lineWidth: 1.5)
                        )
                        .offset(x: 6, y: 6)
                }
                .padding(.bottom, 2)
                Text("DYWorker 内容已遮挡")
                    .font(.headline)
                Text("返回应用后将继续保护授权资料")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("内容已隐私遮挡")
    }
}

/// 斜向半透明动态水印层：不拦截触摸与滚动交互。
struct WatermarkOverlayView: View {
    let text: String

    var body: some View {
        GeometryReader { proxy in
            let cols = max(2, Int((proxy.size.width / 190).rounded(.up)))
            let rows = max(4, Int((proxy.size.height / 140).rounded(.up)))
            VStack(spacing: 78) {
                ForEach(0..<rows, id: \.self) { row in
                    HStack(spacing: 42) {
                        ForEach(0..<cols, id: \.self) { col in
                            Text(text)
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(Color.primary.opacity(0.11))
                                .rotationEffect(.degrees(-22))
                                .fixedSize()
                                .offset(x: (row + col) % 2 == 0 ? 0 : 18)
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// 异常访问触发或策略要求本人再验证的阻塞提示层。
struct ReauthRequiredOverlay: View {
    let message: String
    let isBusy: Bool
    let onVerify: () -> Void

    var body: some View {
        ZStack {
            Color(.systemBackground).opacity(0.96).ignoresSafeArea()
            VStack(spacing: 18) {
                Image(systemName: "faceid")
                    .font(.system(size: 52))
                    .foregroundStyle(Color.accentColor)
                Text("需要重新验证本人身份")
                    .font(.title3.weight(.semibold))
                Text(message.isEmpty ? "为保护授权资料，请验证设备解锁密码或面容 ID 后继续。" : message)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 28)
                Button {
                    onVerify()
                } label: {
                    HStack {
                        if isBusy { ProgressView().tint(.white) }
                        Text(isBusy ? "验证中…" : "验证并继续")
                            .fontWeight(.semibold)
                    }
                    .frame(minWidth: 180)
                    .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .disabled(isBusy)
            }
            .padding(24)
        }
    }
}
