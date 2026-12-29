/**
 * File Description: Plays the script's voiceover and follows the native audio element as it plays.
 * Inputs and outputs: Film -> audio source, timing, playback controls and handlers for new recordings.
 * Used by: editor/src/components/ScriptEditor.tsx.
 */
import { useRef, useState } from "react";
import type { Film } from "../../../src/dl/schema";

export function useScriptPlayback(film: Film) {
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const voiceSec = duration || film.voiceover?.durationSec || 0;
  const [playbackRate, setPlaybackRate] = useState<number>(1.0);

  const setRecording = (url: string, seconds: number) => {
    setAudioUrl(url);
    if (seconds) setDuration(seconds);
  };

  const autoplayRecording = () => {
    if (audioRef.current) {
      audioRef.current.load();
      audioRef.current.play().catch((error) => {
        if (error?.name !== "AbortError") console.warn("[Studio] Could not autoplay the recording", error);
      });
    }
  };

  const togglePlayAudio = (setStatusMsg: (message: { type: "error"; text: string }) => void) => {
    if (!audioRef.current) return;
    if (isPlaying) {
      audioRef.current.pause();
    } else {
      audioRef.current.play().catch((error) => {
        if (error?.name !== "AbortError") setStatusMsg({ type: "error", text: "Could not play the voiceover." });
      });
    }
  };

  const openVideo = (onNavigateToVideo: () => void) => {
    if (audioRef.current) {
      audioRef.current.pause();
      setIsPlaying(false);
    }
    onNavigateToVideo();
  };

  const audioEvents = {
    onTimeUpdate: () => {
      if (audioRef.current) setCurrentTime(audioRef.current.currentTime);
    },
    onLoadedMetadata: () => {
      if (audioRef.current) setDuration(audioRef.current.duration);
    },
    onPlay: () => setIsPlaying(true),
    onPause: () => setIsPlaying(false),
    onEnded: () => {
      setIsPlaying(false);
      setCurrentTime(0);
    },
  };

  const seek = (newTime: number) => {
    setCurrentTime(newTime);
    if (audioRef.current) audioRef.current.currentTime = newTime;
  };

  const changeSpeed = (speed: number) => {
    setPlaybackRate(speed);
    if (audioRef.current) audioRef.current.playbackRate = speed;
  };

  return {
    audioRef, audioUrl, setAudioUrl, audioEvents, voiceSec, duration, isPlaying, currentTime, playbackRate,
    setRecording, autoplayRecording, togglePlayAudio, openVideo, seek, changeSpeed,
  };
}
