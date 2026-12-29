/**
 * File Description: Captures one Voice Booth microphone take, measures its level and room noise, and releases the recorder's audio resources.
 * Inputs and outputs: Booth visibility, tracking callbacks and a take callback -> recording controls, elapsed time, meter, room setting and recorded Blob.
 * Used by: editor/src/components/VoiceBoothModal.tsx.
 */

import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** Owns the microphone from the permission request until the take ends or the Booth closes. */
export function useBoothMicrophone(open: boolean, stopVoiceTracking: () => void) {
  const [isRecording, setIsRecording] = useState(false);
  const [recordElapsedSec, setRecordElapsedSec] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const [roomNoiseMode, setRoomNoiseMode] = useState<"quiet" | "busy">("quiet");
  const [micError, setMicError] = useState<string | null>(null);

  const requestIdRef = useRef(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const isRecordingRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  // Tears down active microphone stream, analyser RAF loop, speech recognition, and recording timer.
  const stopAudioHardware = useCallback(() => {
    // The browser can still grant permission after the Booth closes or reopens.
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

  // Clean up mic hardware whenever modal closes or unmounts.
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
        throw new Error("Microphone recording is unavailable in this browser. Use Upload Audio below.");
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          sampleRate: { ideal: 48000 },
          channelCount: { ideal: 1 },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      if (requestId !== requestIdRef.current) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      mediaStreamRef.current = stream;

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
        onTake(blob);
      };

      recorder.start();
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
      setMicError(err instanceof Error ? err.message : "Microphone permission denied. Use Upload Audio below.");
    }
  }, [stopAudioHardware]);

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

  return {
    isRecording, isRecordingRef, mediaStreamRef, recordElapsedSec, micLevel,
    roomNoiseMode, setRoomNoiseMode, micError, setMicError, startCapture, stopRecording,
  };
}
