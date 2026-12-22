import Cocoa
import WebKit
import CoreGraphics
import CoreImage
import ApplicationServices
import Darwin
#if canImport(AVFoundation)
import AVFoundation
#endif
#if canImport(ScreenCaptureKit)
import ScreenCaptureKit
import CoreMedia
import CoreVideo
import IOSurface
#endif
#if canImport(ScreenCaptureKit) && canImport(AVFoundation)
// Cross-SDK compatibility abstraction for AVAssetWriter (macOS 12.3 through macOS 27+).
// Keeps classic AVAssetWriterInputPixelBufferAdaptor working across macOS 12.3–27+ SDKs
// with zero deprecation warnings under -warnings-as-errors while remaining compilable on older SDKs.
private protocol PixelBufferWriterSession: AnyObject {
    var writerStatus: AVAssetWriter.Status { get }
    var writerError: Error? { get }
    var isReadyForMoreMediaData: Bool { get }
    var pixelBufferPool: CVPixelBufferPool? { get }
    func startSession(atSourceTime startTime: CMTime)
    func append(_ pixelBuffer: CVPixelBuffer, withPresentationTime presentationTime: CMTime) -> Bool
    func markAsFinished()
    func finishWriting(completionHandler handler: @escaping @Sendable () -> Void)
    func cancelWriting()
}

private protocol PixelBufferWriterFactory {
    func makeSession(outputURL: URL, width: Int, height: Int, fps: Int, useHevc: Bool) throws -> PixelBufferWriterSession
}

@available(*, deprecated, message: "macOS 12.3+ AVAssetWriter compatibility backend")
private final class CompatAssetWriterSession: PixelBufferWriterSession {
    private let writer: AVAssetWriter
    private let input: AVAssetWriterInput
    private let adaptor: AVAssetWriterInputPixelBufferAdaptor

    init(outputURL: URL, width: Int, height: Int, fps: Int, useHevc: Bool = false) throws {
        let nextWriter = try AVAssetWriter(outputURL: outputURL, fileType: .mp4)
        nextWriter.shouldOptimizeForNetworkUse = false
        nextWriter.movieFragmentInterval = CMTime(seconds: 2, preferredTimescale: 600)

        let pixels = Double(width * height)
        let baseBitrate = max(2_500_000, min(18_000_000, Int(pixels * Double(max(15, fps)) * 0.09)))
        let targetBitrate = useHevc ? max(1_500_000, Int(Double(baseBitrate) * 0.58)) : baseBitrate
        var compressionProps: [String: Any] = [
            AVVideoAverageBitRateKey: targetBitrate,
            AVVideoExpectedSourceFrameRateKey: fps,
            AVVideoMaxKeyFrameIntervalKey: max(30, fps * 2),
        ]
        if !useHevc {
            compressionProps[AVVideoProfileLevelKey] = AVVideoProfileLevelH264HighAutoLevel
        }
        let codecType: AVVideoCodecType = useHevc ? AVVideoCodecType.hevc : AVVideoCodecType.h264
        let videoSettings: [String: Any] = [
            AVVideoCodecKey: codecType,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: compressionProps,
        ]
        let videoInput = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
        videoInput.expectsMediaDataInRealTime = true

        let sourceAttrs: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA),
            kCVPixelBufferWidthKey as String: width,
            kCVPixelBufferHeightKey as String: height,
            kCVPixelBufferIOSurfacePropertiesKey as String: [:],
        ]
        let pixelAdaptor = AVAssetWriterInputPixelBufferAdaptor(
            assetWriterInput: videoInput,
            sourcePixelBufferAttributes: sourceAttrs
        )

        guard nextWriter.canAdd(videoInput) else {
            throw NSError(domain: "com.agy.pip.recorder", code: 1, userInfo: [NSLocalizedDescriptionKey: "writer_cannot_add_input"])
        }
        nextWriter.add(videoInput)

        guard nextWriter.startWriting() else {
            let msg = nextWriter.error?.localizedDescription ?? "writer_start_failed"
            throw NSError(domain: "com.agy.pip.recorder", code: 2, userInfo: [NSLocalizedDescriptionKey: msg])
        }

        self.writer = nextWriter
        self.input = videoInput
        self.adaptor = pixelAdaptor
    }

    var writerStatus: AVAssetWriter.Status { writer.status }
    var writerError: Error? { writer.error }
    var isReadyForMoreMediaData: Bool { input.isReadyForMoreMediaData }
    var pixelBufferPool: CVPixelBufferPool? { adaptor.pixelBufferPool }

    func startSession(atSourceTime startTime: CMTime) {
        writer.startSession(atSourceTime: startTime)
    }

    func append(_ pixelBuffer: CVPixelBuffer, withPresentationTime presentationTime: CMTime) -> Bool {
        adaptor.append(pixelBuffer, withPresentationTime: presentationTime)
    }

    func markAsFinished() {
        input.markAsFinished()
    }

    func finishWriting(completionHandler handler: @escaping @Sendable () -> Void) {
        writer.finishWriting(completionHandler: handler)
    }

    func cancelWriting() {
        writer.cancelWriting()
    }
}

private struct CompatAssetWriterFactory: PixelBufferWriterFactory {
    @available(*, deprecated)
    private func createCompatSession(outputURL: URL, width: Int, height: Int, fps: Int, useHevc: Bool) throws -> PixelBufferWriterSession {
        try CompatAssetWriterSession(outputURL: outputURL, width: width, height: height, fps: fps, useHevc: useHevc)
    }

    func makeSession(outputURL: URL, width: Int, height: Int, fps: Int, useHevc: Bool) throws -> PixelBufferWriterSession {
        return try (self as CompatAssetWriterFactoryBridge).bridgeMakeSession(outputURL: outputURL, width: width, height: height, fps: fps, useHevc: useHevc)
    }
}

private protocol CompatAssetWriterFactoryBridge {
    func bridgeMakeSession(outputURL: URL, width: Int, height: Int, fps: Int, useHevc: Bool) throws -> PixelBufferWriterSession
}

extension CompatAssetWriterFactory: CompatAssetWriterFactoryBridge {
    @available(*, deprecated)
    func bridgeMakeSession(outputURL: URL, width: Int, height: Int, fps: Int, useHevc: Bool) throws -> PixelBufferWriterSession {
        try createCompatSession(outputURL: outputURL, width: width, height: height, fps: fps, useHevc: useHevc)
    }
}

@available(macOS 12.3, *)
final class WindowVideoRecorder: @unchecked Sendable {
    private let recorderQueue = DispatchQueue(label: "com.agy.pip.recorder", qos: .userInitiated)
    private let stateLock = NSLock()
    private var _isRecording: Bool = false
    private var _isStarting: Bool = false
    private var _isStopping: Bool = false
    private var _recordedWindowId: CGWindowID = 0
    private var _inFlightFrames: Int = 0
    private let maxInFlightFrames: Int = 2
    private let writerFactory: PixelBufferWriterFactory = CompatAssetWriterFactory()

    private var writerSession: PixelBufferWriterSession? = nil
    private var outputURL: URL? = nil
    private var outputPath: String = ""
    private var targetFps: Int = 60
    private var targetUseHevc: Bool = false
    private var writerWidth: Int = 0
    private var writerHeight: Int = 0
    private var startedAtMs: Int64 = 0
    private var firstFramePTS: CMTime = .invalid
    private var lastFramePTS: CMTime = .invalid
    private var frameCount: Int = 0
    private var sessionStarted: Bool = false
    private var isStopping: Bool = false
    private var lastWrittenPixelBuffer: CVPixelBuffer? = nil
    private var pendingStopCompletions: [(([String: Any]) -> Void)] = []
    private static let sharedRgbColorSpace: CGColorSpace = CGColorSpaceCreateDeviceRGB()
    private lazy var ciContext: CIContext = CIContext(options: [.useSoftwareRenderer: false])

    var onStateChange: (([String: Any]) -> Void)?

    var isRecording: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return _isRecording
    }

    var isActive: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return _isRecording || _isStarting || _isStopping
    }

    var recordedWindowId: CGWindowID {
        stateLock.lock()
        defer { stateLock.unlock() }
        return (_isRecording || _isStarting || _isStopping) ? _recordedWindowId : 0
    }

    private func setStateFlags(recording: Bool, starting: Bool, stopping: Bool, windowId: CGWindowID? = nil) {
        stateLock.lock()
        _isRecording = recording
        _isStarting = starting
        _isStopping = stopping
        if let wid = windowId {
            _recordedWindowId = wid
        } else if !recording && !starting && !stopping {
            _recordedWindowId = 0
        }
        stateLock.unlock()
    }

    private func nowEpochMs() -> Int64 {
        Int64((Date().timeIntervalSince1970 * 1000.0).rounded())
    }

    private func makeStateEvent(
        active: Bool,
        outputPath: String,
        startedAt: Int64,
        durationMs: Int64,
        frameCount: Int,
        bytes: Int64,
        error: String?
    ) -> [String: Any] {
        return [
            "event": "recordingState",
            "active": active,
            "outputPath": outputPath,
            "startedAt": startedAt,
            "durationMs": max(0, durationMs),
            "frameCount": max(0, frameCount),
            "bytes": max(0, bytes),
            "error": error ?? NSNull(),
        ]
    }

    private func notifyState(_ payload: [String: Any]) {
        guard let cb = onStateChange else { return }
        DispatchQueue.main.async {
            cb(payload)
        }
    }

    private func resetWriterStateOnQueue() {
        writerSession = nil
        outputURL = nil
        writerWidth = 0
        writerHeight = 0
        firstFramePTS = .invalid
        lastFramePTS = .invalid
        frameCount = 0
        sessionStarted = false
        isStopping = false
        lastWrittenPixelBuffer = nil
    }

    func start(
        outputPath rawPath: String,
        fps: Int = 60,
        windowId: CGWindowID = 0,
        seedPixelBuffer: CVPixelBuffer? = nil,
        codec rawCodec: String = "h264"
    ) {
        let cleanPath = rawPath.trimmingCharacters(in: .whitespacesAndNewlines)
        let clampedFps = max(1, min(60, fps))
        let wantHevc = rawCodec.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "hevc"
        var claimedStart = false
        stateLock.lock()
        if !_isRecording && !_isStarting && !_isStopping {
            _isStarting = true
            _recordedWindowId = windowId
            claimedStart = true
        }
        stateLock.unlock()

        recorderQueue.async { [weak self] in
            guard let self = self else { return }
            self.stateLock.lock()
            let stillStarting = self._isStarting
            self.stateLock.unlock()
            if claimedStart && !stillStarting {
                return
            }
            if !claimedStart || self.isRecording || self.isStopping {
                if claimedStart {
                    self.setStateFlags(recording: self.isRecording, starting: false, stopping: self.isStopping)
                }
                let elapsed = self.startedAtMs > 0 ? max(0, self.nowEpochMs() - self.startedAtMs) : 0
                self.notifyState(self.makeStateEvent(
                    active: self.isRecording,
                    outputPath: self.outputPath,
                    startedAt: self.startedAtMs,
                    durationMs: elapsed,
                    frameCount: self.frameCount,
                    bytes: 0,
                    error: "recording_already_active"
                ))
                return
            }
            guard !cleanPath.isEmpty,
                  cleanPath.hasPrefix("/"),
                  cleanPath.lowercased().hasSuffix(".mp4") else {
                self.setStateFlags(recording: false, starting: false, stopping: false, windowId: 0)
                self.notifyState(self.makeStateEvent(
                    active: false,
                    outputPath: cleanPath,
                    startedAt: 0,
                    durationMs: 0,
                    frameCount: 0,
                    bytes: 0,
                    error: "invalid_output_path"
                ))
                return
            }

            let url = URL(fileURLWithPath: cleanPath)
            let parentDir = url.deletingLastPathComponent()
            do {
                try FileManager.default.createDirectory(at: parentDir, withIntermediateDirectories: true, attributes: nil)
                if FileManager.default.fileExists(atPath: url.path) {
                    try FileManager.default.removeItem(at: url)
                }
            } catch {
                self.setStateFlags(recording: false, starting: false, stopping: false, windowId: 0)
                self.notifyState(self.makeStateEvent(
                    active: false,
                    outputPath: cleanPath,
                    startedAt: 0,
                    durationMs: 0,
                    frameCount: 0,
                    bytes: 0,
                    error: "prepare_output_failed: \(error.localizedDescription)"
                ))
                return
            }

            self.resetWriterStateOnQueue()
            self.outputURL = url
            self.outputPath = cleanPath
            self.targetFps = clampedFps
            self.targetUseHevc = wantHevc
            self.startedAtMs = self.nowEpochMs()
            self.setStateFlags(recording: true, starting: false, stopping: false, windowId: windowId)

            // Seed frame 0 immediately when a recent captured frame is available so completely static
            // windows (which only emit .idle frames afterwards) produce a valid playable MP4.
            if let seed = seedPixelBuffer {
                let seedPTS = CMClockGetTime(CMClockGetHostTimeClock())
                self.processFrameOnQueue(pixelBuffer: seed, presentationTime: seedPTS)
                if !self.isRecording {
                    return
                }
            }

            self.notifyState(self.makeStateEvent(
                active: true,
                outputPath: cleanPath,
                startedAt: self.startedAtMs,
                durationMs: 0,
                frameCount: self.frameCount,
                bytes: 0,
                error: nil
            ))
        }
    }

    func fail(error reason: String) {
        let cleanReason = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        let finalReason = cleanReason.isEmpty ? "stream_error" : cleanReason
        recorderQueue.async { [weak self] in
            guard let self = self else { return }
            if self.isStopping {
                return
            }
            if !self.isRecording {
                self.stateLock.lock()
                let wasStarting = self._isStarting
                self._isStarting = false
                self._recordedWindowId = 0
                self.stateLock.unlock()
                if wasStarting {
                    self.notifyState(self.makeStateEvent(
                        active: false,
                        outputPath: self.outputPath,
                        startedAt: self.startedAtMs,
                        durationMs: 0,
                        frameCount: 0,
                        bytes: 0,
                        error: finalReason
                    ))
                }
                return
            }
            self.failActiveRecordingOnQueue(reason: finalReason)
        }
    }

    func append(pixelBuffer: CVPixelBuffer, presentationTime: CMTime) {
        guard presentationTime.isValid, !presentationTime.isIndefinite else { return }
        stateLock.lock()
        guard _isRecording, _inFlightFrames < maxInFlightFrames else {
            stateLock.unlock()
            return
        }
        _inFlightFrames += 1
        stateLock.unlock()

        recorderQueue.async { [weak self] in
            guard let self = self else { return }
            defer {
                self.stateLock.lock()
                self._inFlightFrames = max(0, self._inFlightFrames - 1)
                self.stateLock.unlock()
            }
            self.processFrameOnQueue(pixelBuffer: pixelBuffer, presentationTime: presentationTime)
        }
    }

    private func initializeWriterOnQueue(width rawW: Int, height rawH: Int) -> Bool {
        guard let url = outputURL, rawW >= 16, rawH >= 16 else { return false }
        let alignedW = max(16, rawW & ~1)
        let alignedH = max(16, rawH & ~1)

        do {
            let session = try writerFactory.makeSession(outputURL: url, width: alignedW, height: alignedH, fps: targetFps, useHevc: targetUseHevc)
            self.writerSession = session
            self.writerWidth = alignedW
            self.writerHeight = alignedH
            return true
        } catch {
            if targetUseHevc {
                // Graceful fallback to H.264 if hardware HEVC encoder is unavailable on older Macs.
                do {
                    let fallback = try writerFactory.makeSession(outputURL: url, width: alignedW, height: alignedH, fps: targetFps, useHevc: false)
                    self.targetUseHevc = false
                    self.writerSession = fallback
                    self.writerWidth = alignedW
                    self.writerHeight = alignedH
                    return true
                } catch {
                    failActiveRecordingOnQueue(reason: "writer_init_failed: \(error.localizedDescription)")
                    return false
                }
            }
            failActiveRecordingOnQueue(reason: "writer_init_failed: \(error.localizedDescription)")
            return false
        }
    }

    private func failActiveRecordingOnQueue(reason: String) {
        let path = outputPath
        let started = startedAtMs
        let frames = frameCount
        let elapsed = started > 0 ? max(0, nowEpochMs() - started) : 0
        setStateFlags(recording: false, starting: false, stopping: false, windowId: 0)
        writerSession?.cancelWriting()
        if frames == 0 && !path.isEmpty {
            try? FileManager.default.removeItem(atPath: path)
        }
        resetWriterStateOnQueue()
        startedAtMs = 0
        let ev = makeStateEvent(
            active: false,
            outputPath: path,
            startedAt: started,
            durationMs: elapsed,
            frameCount: frames,
            bytes: 0,
            error: reason
        )
        notifyState(ev)
        let callbacks = pendingStopCompletions
        pendingStopCompletions.removeAll()
        for cb in callbacks {
            cb(ev)
        }
    }

    private func scalePixelBufferOnQueue(_ source: CVPixelBuffer, session: PixelBufferWriterSession) -> CVPixelBuffer? {
        guard let pool = session.pixelBufferPool else { return nil }
        var pooledOpt: CVPixelBuffer? = nil
        let status = CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &pooledOpt)
        guard status == kCVReturnSuccess, let pooled = pooledOpt else { return nil }

        let dstW = CGFloat(writerWidth)
        let dstH = CGFloat(writerHeight)
        let srcW = CGFloat(CVPixelBufferGetWidth(source))
        let srcH = CGFloat(CVPixelBufferGetHeight(source))
        guard dstW >= 16, dstH >= 16, srcW >= 1, srcH >= 1 else { return nil }

        let scale = min(dstW / srcW, dstH / srcH)
        let scaledW = srcW * scale
        let scaledH = srcH * scale
        let tx = (dstW - scaledW) / 2.0
        let ty = (dstH - scaledH) / 2.0

        let srcImage = CIImage(cvPixelBuffer: source)
        let fitted = srcImage
            .transformed(by: CGAffineTransform(scaleX: scale, y: scale))
            .transformed(by: CGAffineTransform(translationX: tx, y: ty))
        let dstRect = CGRect(x: 0, y: 0, width: dstW, height: dstH)
        let bg = CIImage(color: CIColor(red: 0.047, green: 0.055, blue: 0.078, alpha: 1.0))
            .cropped(to: dstRect)
        let composited = fitted.composited(over: bg)
        ciContext.render(composited, to: pooled, bounds: dstRect, colorSpace: Self.sharedRgbColorSpace)
        return pooled
    }

    private func processFrameOnQueue(pixelBuffer: CVPixelBuffer, presentationTime: CMTime) {
        guard isRecording, !isStopping else { return }

        let bufW = CVPixelBufferGetWidth(pixelBuffer)
        let bufH = CVPixelBufferGetHeight(pixelBuffer)
        guard bufW >= 16, bufH >= 16 else { return }

        if writerSession == nil {
            guard initializeWriterOnQueue(width: bufW, height: bufH) else { return }
        }
        guard let session = writerSession else { return }

        if session.writerStatus == .failed || session.writerStatus == .cancelled {
            failActiveRecordingOnQueue(reason: session.writerError?.localizedDescription ?? "writer_failed")
            return
        }
        guard session.isReadyForMoreMediaData else { return }

        if !sessionStarted {
            session.startSession(atSourceTime: presentationTime)
            firstFramePTS = presentationTime
            sessionStarted = true
        } else if lastFramePTS.isValid, CMTimeCompare(presentationTime, lastFramePTS) <= 0 {
            return
        }

        let bufFormat = CVPixelBufferGetPixelFormatType(pixelBuffer)
        let bufferToAppend: CVPixelBuffer
        if bufW == writerWidth && bufH == writerHeight && bufFormat == kCVPixelFormatType_32BGRA {
            bufferToAppend = pixelBuffer
        } else if let scaled = scalePixelBufferOnQueue(pixelBuffer, session: session) {
            bufferToAppend = scaled
        } else {
            return
        }

        if session.append(bufferToAppend, withPresentationTime: presentationTime) {
            lastFramePTS = presentationTime
            frameCount += 1
            // Retain only the first written buffer so a 1-frame static recording can append a tail frame on stop
            // without holding an extra IOSurface during normal multi-frame capture.
            lastWrittenPixelBuffer = (frameCount == 1) ? bufferToAppend : nil
        } else if session.writerStatus == .failed {
            failActiveRecordingOnQueue(reason: session.writerError?.localizedDescription ?? "append_failed")
        }
    }

    func stop(emitIfIdle: Bool = true, completion: (([String: Any]) -> Void)? = nil) {
        recorderQueue.async { [weak self] in
            guard let self = self else { return }
            self.stopOnQueue(emitIfIdle: emitIfIdle, notifyCallback: true, completion: completion)
        }
    }

    private final class SyncStopWaitState: @unchecked Sendable {
        private let lock = NSLock()
        private var timedOut: Bool = false
        private var event: [String: Any]? = nil

        func complete(with ev: [String: Any]) -> Bool {
            lock.lock()
            defer { lock.unlock() }
            event = ev
            return timedOut
        }

        func markTimedOutAndTakeEvent() -> [String: Any]? {
            lock.lock()
            defer { lock.unlock() }
            timedOut = true
            return event
        }
    }

    @discardableResult
    func stopSync(timeout: TimeInterval = 2.5, notifyCallback: Bool = true) -> (event: [String: Any]?, alreadyNotified: Bool) {
        let sem = DispatchSemaphore(value: 0)
        let waitState = SyncStopWaitState()
        var shouldWait = false
        var wasAlreadyStopping = false
        recorderQueue.sync {
            if self.isActive {
                shouldWait = true
                let alreadyStopping = self.isStopping
                wasAlreadyStopping = alreadyStopping
                self.stopOnQueue(emitIfIdle: false, notifyCallback: notifyCallback) { [weak self] ev in
                    let callerTimedOut = waitState.complete(with: ev)
                    if callerTimedOut && !notifyCallback && !alreadyStopping {
                        self?.notifyState(ev)
                    }
                    sem.signal()
                }
            }
        }
        guard shouldWait else {
            return (nil, false)
        }
        _ = sem.wait(timeout: .now() + timeout)
        let capturedEvent = waitState.markTimedOutAndTakeEvent()
        return (capturedEvent, wasAlreadyStopping)
    }

    private func computeDurationMs(first: CMTime, last: CMTime, startedAt: Int64) -> Int64 {
        if first.isValid && last.isValid {
            let sec = CMTimeGetSeconds(CMTimeSubtract(last, first))
            if sec.isFinite && sec >= 0 {
                return Int64((sec * 1000.0).rounded())
            }
        }
        if startedAt > 0 {
            return max(0, nowEpochMs() - startedAt)
        }
        return 0
    }

    private func fileSizeBytes(at path: String) -> Int64 {
        guard !path.isEmpty,
              let attrs = try? FileManager.default.attributesOfItem(atPath: path),
              let num = attrs[.size] as? NSNumber else {
            return 0
        }
        return num.int64Value
    }

    private func stopOnQueue(emitIfIdle: Bool, notifyCallback: Bool, completion: (([String: Any]) -> Void)?) {
        if !isRecording && !isStopping {
            setStateFlags(recording: false, starting: false, stopping: false, windowId: 0)
            let idleEvent = makeStateEvent(
                active: false,
                outputPath: outputPath,
                startedAt: 0,
                durationMs: 0,
                frameCount: 0,
                bytes: 0,
                error: nil
            )
            if emitIfIdle && notifyCallback {
                notifyState(idleEvent)
            }
            completion?(idleEvent)
            return
        }
        if isStopping {
            if let completion = completion {
                pendingStopCompletions.append(completion)
            }
            return
        }

        // Static-window single-frame tail: duplicate frame 0 at current host clock (minimum +0.25s offset)
        // so QuickTime/AVPlayer plays single-frame static recordings cleanly with durationMs > 0.
        if let activeSession = writerSession,
           frameCount == 1,
           activeSession.writerStatus == .writing,
           let tailBuffer = lastWrittenPixelBuffer,
           lastFramePTS.isValid {
            let nowPTS = CMClockGetTime(CMClockGetHostTimeClock())
            let minTailPTS = CMTimeAdd(lastFramePTS, CMTime(seconds: 0.25, preferredTimescale: 600))
            let tailPTS = CMTimeCompare(nowPTS, minTailPTS) >= 0 ? nowPTS : minTailPTS
            if activeSession.isReadyForMoreMediaData,
               activeSession.append(tailBuffer, withPresentationTime: tailPTS) {
                lastFramePTS = tailPTS
                frameCount += 1
            }
        }

        isStopping = true
        setStateFlags(recording: false, starting: false, stopping: true)
        if let completion = completion {
            pendingStopCompletions.append(completion)
        }

        let capturedSession = writerSession
        let capturedPath = outputPath
        let capturedStartedAt = startedAtMs
        let capturedFrames = frameCount
        let capturedFirst = firstFramePTS
        let capturedLast = lastFramePTS

        writerSession = nil
        outputURL = nil
        writerWidth = 0
        writerHeight = 0
        firstFramePTS = .invalid
        lastFramePTS = .invalid
        frameCount = 0
        sessionStarted = false
        startedAtMs = 0
        lastWrittenPixelBuffer = nil

        guard let activeSession = capturedSession,
              capturedFrames > 0,
              activeSession.writerStatus == .writing else {
            capturedSession?.cancelWriting()
            if !capturedPath.isEmpty {
                try? FileManager.default.removeItem(atPath: capturedPath)
            }
            let ev = makeStateEvent(
                active: false,
                outputPath: capturedPath,
                startedAt: capturedStartedAt,
                durationMs: 0,
                frameCount: capturedFrames,
                bytes: 0,
                error: capturedFrames == 0 ? "no_frames_captured" : (capturedSession?.writerError?.localizedDescription ?? "writer_not_writing")
            )
            isStopping = false
            setStateFlags(recording: false, starting: false, stopping: false, windowId: 0)
            if notifyCallback {
                notifyState(ev)
            }
            let callbacks = pendingStopCompletions
            pendingStopCompletions.removeAll()
            for cb in callbacks {
                cb(ev)
            }
            return
        }

        activeSession.markAsFinished()
        activeSession.finishWriting { [weak self] in
            guard let self = self else { return }
            let durationMs = self.computeDurationMs(first: capturedFirst, last: capturedLast, startedAt: capturedStartedAt)
            let bytes = self.fileSizeBytes(at: capturedPath)
            let errStr: String? = (activeSession.writerStatus == .completed)
                ? nil
                : (activeSession.writerError?.localizedDescription ?? "writer_finish_failed")
            let ev = self.makeStateEvent(
                active: false,
                outputPath: capturedPath,
                startedAt: capturedStartedAt,
                durationMs: durationMs,
                frameCount: capturedFrames,
                bytes: bytes,
                error: errStr
            )
            self.recorderQueue.async {
                self.isStopping = false
                self.setStateFlags(recording: false, starting: false, stopping: false, windowId: 0)
                if notifyCallback {
                    self.notifyState(ev)
                }
                let callbacks = self.pendingStopCompletions
                self.pendingStopCompletions.removeAll()
                for cb in callbacks {
                    cb(ev)
                }
            }
        }
    }
}
#endif
