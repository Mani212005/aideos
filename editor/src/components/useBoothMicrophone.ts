/**
 * File Description: Captures one microphone take, enumerates input devices, measures live level and room noise, preserves audio if a device disconnects, and releases hardware cleanly.
 * Inputs and outputs: Active visibility, optional device id and tracking callback -> recording controls, device list, elapsed time, live meter, room setting and recorded Blob.
 * Used by: editor/src/components/useBoothVoiceFollowing.ts and editor/src/components/paper/PaperPage.tsx.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}

/** Turns browser MediaDevices errors into plain English with a clear next step. */
function plainMicError(err: unknown): string {
  if (err && typeof err === "object" && "name" in err) {
    const name = String((err as { name: unknown }).name);
    if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
      return "Microphone access was refused. Allow it in your browser, or upload a recording in Settings.";
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") {
      return "No microphone was found. Connect one, or upload a recording in Settings.";
    }
    if (name === "NotReadableError" || name === "TrackStartError") {
      return "Your microphone is in use by another app. Close it or pick another microphone in Settings.";
    }
  }
  if (err instanceof Error && err.message) return err.message;
  return "Could not start the microphone. Check your browser permissions or upload a recording in Settings.";
}

/** Owns the microphone from the permission request until the take ends or the page closes. */
export function useBoothMicrophone(open: boolean, stopVoiceTracking: () => void) {
  const [isRecording, setIsRecording] = useState(false);
  const [recordElapsedSec, setRecordElapsedSec] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const [roomNoiseMode, setRoomNoiseMode] = useState<"quiet" | "busy">("quiet");
  const [micError, setMicError] = useState<string | null>(null);
  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");
  const [hasMicDevice, setHasMicDevice] = useState<boolean>(true);

  const requestIdRef = useRef(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const isRecordingRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const refreshDevices = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const inputs = list
        .filter((d) => d.kind === "audioinput")
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label.trim() || (idx === 0 ? "Built-in mic" : `Microphone ${idx + 1}`),
        }));
      setDevices(inputs);
      setHasMicDevice(inputs.length > 0 || list.length === 0);
    } catch {
      // Some browsers restrict enumerateDevices before permission is granted.
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void refreshDevices();
    const md = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    if (!md?.addEventListener) return;
    const onChange = () => void refreshDevices();
    md.addEventListener("devicechange", onChange);
    return () => md.removeEventListener("devicechange", onChange);
  }, [open, refreshDevices]);

  // Tears down active microphone stream, analyser RAF loop, speech recognition, and recording timer.
  const stopAudioHardware = useCallback(() => {
    // A pending microphone request can still resolve after the page closes or reopens.
    requestIdRef.current++;
    isRecordingRef.current = false;
    stopVoiceTracking();
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) track.stop();
      mediaStreamRef.current = null;
    }
    setMicLevel(0);
  }, [stopVoiceTracking]);

  // Clean up mic hardware whenever page closes or unmounts.
  useLayoutEffect(() => {
    if (!open) stopAudioHardware();
    return () => stopAudioHardware();
  }, [open, stopAudioHardware]);

  // Starts full-bandwidth 48 kHz studio mic capture with VU meter, room-noise check, and live voice tracking.
  const startCapture = useCallback(async (onStart: () => void, onTake: (blob: Blob) => void) => {
    const requestId = ++requestIdRef.current;
    setMicError(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        throw new Error("Microphone recording is unavailable in this browser. Upload a recording in Settings.");
      }
      const audioConstraints: MediaTrackConstraints = {
        sampleRate: { ideal: 48000 },
        channelCount: { ideal: 1 },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      };
      if (selectedDeviceId) {
        audioConstraints.deviceId = { exact: selectedDeviceId };
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      if (requestId !== requestIdRef.current) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      mediaStreamRef.current = stream;
      void refreshDevices();

      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);

      const samples = new Float32Array(analyser.fftSize);
      const noiseFloorReadings: number[] = [];
      const pollLevel = () => {
        analyser.getFloatTimeDomainData(samples);
        let sumSq = 0;
        for (let i = 0; i < samples.length; i++) sumSq += samples[i] * samples[i];
        const rms = Math.sqrt(sumSq / samples.length);
        setMicLevel(Math.min(1, rms * 6.5));
        if (noiseFloorReadings.length < 18) {
          noiseFloorReadings.push(rms);
          if (noiseFloorReadings.length === 18) {
            const avgFloor = noiseFloorReadings.reduce((a, b) => a + b, 0) / noiseFloorReadings.length;
            setRoomNoiseMode(avgFloor > 0.025 ? "busy" : "quiet");
          }
        }
        rafRef.current = requestAnimationFrame(pollLevel);
      };
      rafRef.current = requestAnimationFrame(pollLevel);

      chunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        stopAudioHardware();
        setIsRecording(false);
        if (blob.size > 0) onTake(blob);
        else setMicError("Recording stopped before any sound was captured. Try again or upload a recording in Settings.");
      };
      // If the microphone disconnects mid-take, stop cleanly so everything already recorded is preserved.
      const primaryTrack = stream.getAudioTracks()[0];
      if (primaryTrack) {
        primaryTrack.addEventListener("ended", () => {
          if (isRecordingRef.current && recorder.state !== "inactive") {
            setMicError("Your microphone stopped unexpectedly. Keeping what was already recorded.");
            recorder.stop();
          }
        });
      }

      recorder.start(250);
      isRecordingRef.current = true;
      setIsRecording(true);
      setRecordElapsedSec(0);
      onStart();
      timerRef.current = window.setInterval(() => {
        setRecordElapsedSec((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      stopAudioHardware();
      setIsRecording(false);
      setMicError(plainMicError(err));
    }
  }, [refreshDevices, selectedDeviceId, stopAudioHardware]);

  // Stops the active MediaRecorder session and triggers auto-clean + Studio Polish.
  const stopRecording = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== "inactive") {
      rec.stop();
    } else {
      stopAudioHardware();
      setIsRecording(false);
    }
  }, [stopAudioHardware]);

  const activeDeviceLabel = selectedDeviceId
    ? (devices.find((d) => d.deviceId === selectedDeviceId)?.label ?? "Selected mic")
    : (devices[0]?.label || (hasMicDevice ? "Built-in mic" : "No microphone"));

  return {
    isRecording, isRecordingRef, mediaStreamRef, recordElapsedSec, micLevel,
    roomNoiseMode, setRoomNoiseMode, micError, setMicError,
    devices, selectedDeviceId, setSelectedDeviceId, activeDeviceLabel, hasMicDevice,
    startCapture, stopRecording,
  };
}
