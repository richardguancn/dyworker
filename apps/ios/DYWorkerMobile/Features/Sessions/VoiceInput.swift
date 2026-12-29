import AVFoundation
import Observation
import Speech

@MainActor
@Observable
final class VoiceInput {
    enum Phase { case idle, requesting, recording, finishing }
    private(set) var phase = Phase.idle
    private(set) var transcript = ""
    private var generation = 0
    private var engine: AVAudioEngine?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var recognition: SFSpeechRecognitionTask?
    private var recognizer: SFSpeechRecognizer?
    var active: Bool { phase != .idle }

    func start(onResult: @escaping (String) -> Void, onError: @escaping (String, Bool) -> Void) async {
        guard !active else { return }
        generation += 1
        let id = generation
        phase = .requesting
        let speech = await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
        guard generation == id else { return }
        guard speech == .authorized else {
            reset()
            onError("需要允许语音识别才能使用语音输入。", speech == .denied)
            return
        }
        let allowed = await AVAudioApplication.requestRecordPermission()
        guard generation == id else { return }
        guard allowed else {
            reset()
            onError("请在设置中允许 DYWorker 使用麦克风。", true)
            return
        }
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN")), recognizer.isAvailable else {
            reset()
            onError("中文语音识别暂不可用，请稍后重试。", false)
            return
        }
        self.recognizer = recognizer
        let engine = AVAudioEngine()
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.addsPunctuation = true
        if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
        self.request = request
        do {
            let audio = AVAudioSession.sharedInstance()
            try audio.setCategory(.record, mode: .measurement)
            try audio.setActive(true)
            let node = engine.inputNode
            let format = node.outputFormat(forBus: 0)
            guard format.channelCount > 0, format.sampleRate > 0 else { throw CocoaError(.fileReadUnknown) }
            Self.installTap(node, format: format, request: request)
            self.engine = engine
            try engine.start()
        } catch {
            reset()
            onError("麦克风暂不可用，请检查音频设备后重试。", false)
            return
        }
        phase = .recording
        recognition = recognizer.recognitionTask(with: request) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let finished = result?.isFinal == true || error != nil
            Task { @MainActor in
                guard let self, self.generation == id else { return }
                if let text, !text.isEmpty { self.transcript = text }
                if finished {
                    let final = self.transcript
                    self.reset()
                    if final.isEmpty { onError("没有识别到语音，请重新说一次。", false) }
                    else { onResult(final) }
                }
            }
        }
    }

    // 音频回调运行在系统实时线程。
    nonisolated private static func installTap(_ node: AVAudioInputNode, format: AVAudioFormat,
                                               request: SFSpeechAudioBufferRecognitionRequest) {
        node.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            request.append(buffer)
        }
    }

    func finish(onResult: @escaping (String) -> Void) {
        guard phase == .recording else { return }
        phase = .finishing
        stopAudio()
        let id = generation
        Task {
            try? await Task.sleep(for: .seconds(3))
            guard generation == id else { return }
            let final = transcript
            reset()
            onResult(final)
        }
    }

    func reset() {
        generation += 1
        stopAudio()
        recognition?.cancel()
        recognition = nil
        recognizer = nil
        transcript = ""
        phase = .idle
    }

    private func stopAudio() {
        guard request != nil else { return }
        engine?.stop()
        engine?.inputNode.removeTap(onBus: 0)
        engine = nil
        request?.endAudio()
        request = nil
        let audio = AVAudioSession.sharedInstance()
        try? audio.setActive(false, options: .notifyOthersOnDeactivation)
        try? audio.setCategory(.ambient)
    }
}
