import SwiftUI

@main
struct DYWorkerMobileApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @State private var store = AppStore()
    @State private var showPrivacyCurtain = false

    var body: some Scene {
        WindowGroup {
            ZStack {
                RootTabView()
                    .environment(store)

                if store.reauthRequired && !store.isDemoMode {
                    ReauthRequiredOverlay(
                        message: store.reauthReason,
                        isBusy: store.securityManager.isAuthenticating
                    ) {
                        Task { _ = await store.confirmReauth() }
                    }
                }

                if showPrivacyCurtain {
                    PrivacyCurtainOverlay()
                }
            }
        }
        .onChange(of: scenePhase) { _, newPhase in
            switch newPhase {
            case .inactive, .background:
                showPrivacyCurtain = true
                if newPhase == .background {
                    store.securityManager.invalidateAuthentication()
                }
            case .active:
                showPrivacyCurtain = false
                store.handleAppBecameActive()
            @unknown default:
                break
            }
        }
    }
}
