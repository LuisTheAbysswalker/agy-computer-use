import Cocoa
import CoreGraphics
#if canImport(AVFoundation)
import AVFoundation
#endif
#if canImport(ScreenCaptureKit)
import ScreenCaptureKit
#endif

extension PipController {
    func isRecorderActive() -> Bool {
        #if canImport(ScreenCaptureKit) && canImport(AVFoundation)
        if #available(macOS 12.3, *), let recorder = videoRecorderAny as? WindowVideoRecorder {
            return recorder.isActive
        }
        #endif
        return isRecordingActive
    }

    func finalizeRecordingBeforeTargetSwitch(nextWindowId: CGWindowID) {
        #if canImport(ScreenCaptureKit) && canImport(AVFoundation)
        if #available(macOS 12.3, *), let recorder = videoRecorderAny as? WindowVideoRecorder, recorder.isActive {
            let recordedWid = recorder.recordedWindowId
            let effectiveOldWid = recordedWid > 0 ? recordedWid : currentWindowId
            if nextWindowId != effectiveOldWid {
                let res = recorder.stopSync(timeout: 2.5, notifyCallback: false)
                isRecordingActive = false
                activeRecordingMinFps = nil
                activeRecordingMinEdge = nil
                // If stopSync completed within timeout, emit synchronously before switching streams;
                // if it timed out, SyncStopWaitState guarantees late notifyState(ev) emits the final path/bytes.
                if let ev = res.event, !res.alreadyNotified {
                    emit(ev)
                }
            }
        }
        #endif
    }

    private func computeDesiredStreamEdge(forFrame frameOverride: NSRect? = nil) -> CGFloat {
        let scale = max(1.0, panel?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0)
        let frame = frameOverride ?? pendingAnimatedFrame ?? panel?.frame ?? NSRect(origin: .zero, size: compactSize)
        let panelLong = max(frame.width, frame.height) * scale
        if expanded {
            return max(1600, min(2400, panelLong))
        }
        return max(960, min(1920, panelLong))
    }

    func syncNativeStream(
        targetFrame: NSRect? = nil,
        forceForRecording: Bool = false,
        minFps: Int? = nil,
        minEdge: Int? = nil,
        forceRebuild: Bool = false
    ) {
        #if canImport(ScreenCaptureKit)
        if #available(macOS 12.3, *), let streamer = nativeStreamerAny as? NativeWindowStreamer {
            let keepAliveForRecording = forceForRecording || isRecorderActive()
            if (panel.isVisible || keepAliveForRecording), currentWindowId > 0, hasNativeScreenAccess() {
                let recMinFps = minFps ?? (keepAliveForRecording ? activeRecordingMinFps : nil)
                let recMinEdge = minEdge ?? (keepAliveForRecording ? activeRecordingMinEdge : nil)
                let effectiveFps: Int
                let effectiveAutoFps: Bool
                if let reqFps = recMinFps {
                    effectiveFps = max(currentFps, max(1, min(60, reqFps)))
                    effectiveAutoFps = false
                } else {
                    effectiveFps = currentFps
                    effectiveAutoFps = currentAutoFps
                }
                let baseEdge = computeDesiredStreamEdge(forFrame: targetFrame)
                let effectiveEdge = recMinEdge.map { max(baseEdge, CGFloat($0)) } ?? baseEdge
                streamer.start(
                    windowId: currentWindowId,
                    fps: effectiveFps,
                    autoFps: effectiveAutoFps,
                    expanded: expanded,
                    includeVirtualCursor: virtualCursorEnabled,
                    maxEdge: effectiveEdge,
                    forceRebuild: forceRebuild
                )
            } else {
                streamer.stop()
            }
        }
        #endif
    }

    func stopNativeStream() {
        #if canImport(ScreenCaptureKit)
        if #available(macOS 12.3, *), let streamer = nativeStreamerAny as? NativeWindowStreamer {
            streamer.stop()
        }
        #endif
    }

    private func emitRecordingError(_ reason: String, outputPath: String = "") {
        isRecordingActive = false
        emit([
            "event": "recordingState",
            "active": false,
            "outputPath": outputPath,
            "startedAt": Int64(0),
            "durationMs": Int64(0),
            "frameCount": 0,
            "bytes": Int64(0),
            "error": reason,
        ])
    }

    func startRecordingCommand(outputPath: String, fps: Int, windowId requestedWindowId: CGWindowID = 0, codec: String = "h264") {
        #if canImport(ScreenCaptureKit) && canImport(AVFoundation)
        if #available(macOS 12.3, *),
           let recorder = videoRecorderAny as? WindowVideoRecorder,
           let streamer = nativeStreamerAny as? NativeWindowStreamer {
            if recorder.isActive {
                recorder.start(outputPath: outputPath, fps: fps, codec: codec)
                return
            }
            guard hasNativeScreenAccess() else {
                emitRecordingError("screen_recording_permission_required", outputPath: outputPath)
                return
            }
            let targetWid = requestedWindowId > 0 ? requestedWindowId : currentWindowId
            guard targetWid > 0 else {
                emitRecordingError("no_target_window", outputPath: outputPath)
                return
            }
            if targetWid != currentWindowId {
                currentWindowId = targetWid
            }
            let safeRecFps = max(1, min(60, fps))
            activeRecordingMinFps = safeRecFps
            activeRecordingMinEdge = 1920
            syncNativeStream(
                targetFrame: pendingAnimatedFrame,
                forceForRecording: true,
                minFps: safeRecFps,
                minEdge: 1920
            )
            // Fail closed: NEVER report active:true if SCStream cannot start.
            guard streamer.isStreamingOrStarting(windowId: targetWid) else {
                activeRecordingMinFps = nil
                activeRecordingMinEdge = nil
                emitRecordingError("stream_not_active", outputPath: outputPath)
                return
            }
            let seedBuffer = streamer.latestCapturedPixelBuffer(for: targetWid)
            recorder.start(outputPath: outputPath, fps: safeRecFps, windowId: targetWid, seedPixelBuffer: seedBuffer, codec: codec)
            return
        }
        #endif
        emitRecordingError("recording_unavailable", outputPath: outputPath)
    }

    func handleGrabFrameCommand(reqId: String, windowId: CGWindowID, maxDimension: Int, quality: Int) {
        guard !reqId.isEmpty else { return }
        #if canImport(ScreenCaptureKit)
        if #available(macOS 12.3, *),
           let streamer = nativeStreamerAny as? NativeWindowStreamer,
           nativeStreamActive,
           windowId > 0 {
            streamer.grabJpegFrame(windowId: windowId, maxDimension: maxDimension, quality: quality) { [weak self] data, width, height in
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    if let jpeg = data, !jpeg.isEmpty, width > 0, height > 0 {
                        self.emit([
                            "event": "frameGrabbed",
                            "reqId": reqId,
                            "ok": true,
                            "windowId": Int(windowId),
                            "width": width,
                            "height": height,
                            "data": jpeg.base64EncodedString(),
                        ])
                    } else {
                        self.emit([
                            "event": "frameGrabbed",
                            "reqId": reqId,
                            "ok": false,
                            "reason": "no_frame",
                        ])
                    }
                }
            }
            return
        }
        #endif
        emit([
            "event": "frameGrabbed",
            "reqId": reqId,
            "ok": false,
            "reason": "stream_inactive",
        ])
    }

    func stopRecordingCommand(emitIfIdle: Bool = true) {
        let hadOverride = activeRecordingMinFps != nil || activeRecordingMinEdge != nil
        #if canImport(ScreenCaptureKit) && canImport(AVFoundation)
        if #available(macOS 12.3, *), let recorder = videoRecorderAny as? WindowVideoRecorder {
            let wasActive = recorder.isActive
            recorder.stop(emitIfIdle: emitIfIdle)
            if !wasActive && hadOverride {
                activeRecordingMinFps = nil
                activeRecordingMinEdge = nil
                syncNativeStream()
            }
            return
        }
        #endif
        if hadOverride {
            activeRecordingMinFps = nil
            activeRecordingMinEdge = nil
            syncNativeStream()
        }
        if emitIfIdle {
            isRecordingActive = false
            emit([
                "event": "recordingState",
                "active": false,
                "outputPath": "",
                "startedAt": Int64(0),
                "durationMs": Int64(0),
                "frameCount": 0,
                "bytes": Int64(0),
                "error": NSNull(),
            ])
        }
    }

    func stopRecordingSyncIfActive() {
        #if canImport(ScreenCaptureKit) && canImport(AVFoundation)
        if #available(macOS 12.3, *), let recorder = videoRecorderAny as? WindowVideoRecorder {
            let res = recorder.stopSync(timeout: 2.5, notifyCallback: false)
            if let ev = res.event, !res.alreadyNotified {
                emit(ev)
            }
        }
        #endif
        isRecordingActive = false
        activeRecordingMinFps = nil
        activeRecordingMinEdge = nil
    }

    func setNativePaused(_ paused: Bool) {
        nativePaused = paused
        #if canImport(ScreenCaptureKit)
        if #available(macOS 12.3, *), let streamer = nativeStreamerAny as? NativeWindowStreamer {
            streamer.setPaused(paused)
        }
        #endif
    }

    func applyVideoTransform(zoom: CGFloat, panX: CGFloat, panY: CGFloat) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if zoom <= 1.01 {
            videoLayer.transform = CATransform3DIdentity
        } else {
            var t = CATransform3DIdentity
            t = CATransform3DTranslate(t, panX, -panY, 0)
            t = CATransform3DScale(t, zoom, zoom, 1)
            videoLayer.transform = t
        }
        CATransaction.commit()
    }
}
