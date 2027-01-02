/**
 * File Description: The conversational start page: asks only what is still missing, one big question at a time, over stationary blurred frames that form behind the card. Supports Tall/Wide/Both, side-by-side length wheels and voice pickers, real Studio channels and look previews, editable defaults, always-asked storyboard-or-auto choice (with own-voice recording step shown in red), and the final order card that hands real settings to the film job.
 * Inputs and outputs: initial idea/script text, optional storyboard files, Studio maker/team button props, and onStarted / onExit callbacks -> full conversational flow inside the Studio workspace.
 * Used by: editor/src/components/shell/FilmsHome.tsx.
 */

import { ArrowLeft, ArrowRight, ArrowUp, Check, Grid2x2, Mic, VolumeX } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Connection } from "../../../../backend/agentRun/connectionTypes";
import type { Seat, Team } from "../../../../backend/team/types";
import type { Film } from "../../../../src/dl/schema";
import { MAX_ANSWER_CHARS, NO_CHANNEL } from "../../../../src/vision";
import { startFilm } from "../../state/startFilm";
import { followVoiceOnDevice, readFollowStatus } from "../../utils/followVoice";
import { Goldfish } from "../Goldfish";
import { TeamButton, type Who } from "../team/TeamButton";
import { Note, Spinner } from "../ui";
import { LOOK_PREVIEW_IMAGE, SHAPE_PREVIEW_IMAGE, StartStageBackdrop } from "./StartStageBackdrop";
import { StartTimeWheel } from "./StartTimeWheel";
import {
  DEFAULT_WHEEL_SEC,
  LOOK_OPTIONS,
  NOT_SURE_NOTE,
  SHAPE_NAMES,
  SHORT_MAX_SEC,
  VOICE_OPTIONS,
  applyChannelLook,
  buildStartSubmission,
  channelFixedLook,
  channelPreviewLook,
  formatMmSs,
  freshStartState,
  isStepAnswered,
  lookLabel,
  nextStep,
  parseStartInput,
  popHistory,
  pushHistory,
  questionHeading,
  splitStep,
  stepsFor,
  stopSummaryText,
  usesOwnVoice,
  voiceLabel,
  type StartChannel,
  type StartLook,
  type StartMode,
  type StartShape,
  type StartState,
  type StartVoice,
} from "./startConversationState";
import "./startConversation.css";

export interface StartConversationResultOptions {
  scriptAccepted?: boolean;
  storyboardMode: StartMode;
  isPastedScript: boolean;
}

export interface StartConversationProps {
  initialText: string;
  storyboardFiles: readonly File[];
  filmIds: readonly string[];
  agent: string | null;
  who: Who;
  teamPicked: boolean;
  seat: Seat | null;
  team?: Team | null;
  trouble: string | null;
  connections: readonly Connection[];
  onOpenTeam: () => void;
  onExit: () => void;
  onStarted: (
    film: Film,
    forTeam: string | null,
    source: "clip" | "story",
    options?: StartConversationResultOptions,
  ) => Promise<boolean>;
}

const WAVE_HEIGHTS = (count: number): number[] =>
  Array.from({ length: count }, (_, k) => 24 + Math.round(70 * Math.abs(Math.sin(k * 1.7) * Math.cos(k * 0.6))));

function VoiceWave({ count, studio = false }: { count: number; studio?: boolean }) {
  const heights = useMemo(() => WAVE_HEIGHTS(count), [count]);
  return (
    <span className={`sc-wave${studio ? " is-studio" : ""}`} aria-hidden="true">
      {heights.map((h, idx) => (
        <i key={idx} style={{ "--sc-h": h, "--sc-k2": idx } as React.CSSProperties} />
      ))}
    </span>
  );
}

function ModeRoad({ steps }: { steps: readonly string[] }) {
  return (
    <span className="sc-path" aria-hidden="true">
      {steps.map((label, idx) => (
        <span key={label} className="contents">
          {idx > 0 ? <span className="sc-path-line" /> : null}
          <i className={`sc-path-node${/^You/.test(label) ? " is-you" : ""}`} data-label={label} />
        </span>
      ))}
    </span>
  );
}

/** One-question-at-a-time start conversation over stationary forming frames. */
export function StartConversation({
  initialText,
  storyboardFiles,
  filmIds,
  agent,
  who,
  teamPicked,
  seat,
  team = null,
  trouble,
  connections,
  onOpenTeam,
  onExit,
  onStarted,
}: StartConversationProps) {
  const [channels, setChannels] = useState<StartChannel[]>([]);
  const [channelsLoaded, setChannelsLoaded] = useState(false);
  const [state, setState] = useState<StartState>(() => parseStartInput(initialText, freshStartState(), undefined, []).state);
  const [sayText, setSayText] = useState("");
  const [liveChars, setLiveChars] = useState(0);
  const [hoverLook, setHoverLook] = useState<StartLook | null>(null);
  const [hoverChannel, setHoverChannel] = useState<StartChannel | null>(null);
  const [wheelValues, setWheelValues] = useState<Record<StartShape, number>>({
    tall: state.answers.time_tall ?? DEFAULT_WHEEL_SEC.tall,
    wide: state.answers.time_wide ?? DEFAULT_WHEEL_SEC.wide,
  });
  const [wheelValid, setWheelValid] = useState<Record<StartShape, boolean>>({ tall: true, wide: true });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [followAvailable, setFollowAvailable] = useState(false);

  const stopFollowRef = useRef<(() => void) | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const heardTextRef = useRef("");
  const frontRef = useRef<HTMLElement | null>(null);

  // Move focus out of the hidden StartBox textarea into the conversation so keyboard shortcuts (1-4) work immediately.
  useEffect(() => {
    frontRef.current?.focus({ preventScroll: true });
  }, []);

  // Show the microphone only when Studio's own on-device recognizer is available (no cloud browser speech fallback).
  useEffect(() => {
    let active = true;
    const hasMicApi = typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
    if (!hasMicApi) return;
    void readFollowStatus().then((status) => {
      if (active) setFollowAvailable(status.available === true);
    });
    return () => {
      active = false;
    };
  }, []);
  const shownWho: Who = who === "team" && teamPicked ? "team" : "alone";

  // Load real channels from the Studio server and re-parse initial text against channel names once loaded.
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const load = () => {
      fetch("/api/vision/channels", { signal: controller.signal })
        .then(async (res) => {
          const data = (await res.json()) as { channels?: StartChannel[] };
          if (!active) return;
          const loaded = Array.isArray(data.channels) ? data.channels : [];
          setChannels(loaded);
          setChannelsLoaded(true);
          if (loaded.length > 0) {
            setState((prev) => {
              if (prev.answers.channel) return prev;
              const reparsed = parseStartInput(initialText, prev, undefined, loaded).state;
              return reparsed.answers.channel ? { ...prev, answers: reparsed.answers } : prev;
            });
          }
        })
        .catch(() => {
          if (active) setChannelsLoaded(true);
        });
    };
    load();
    window.addEventListener("studio-brands-changed", load);
    return () => {
      active = false;
      controller.abort();
      window.removeEventListener("studio-brands-changed", load);
    };
  }, [initialText]);

  // Stops the on-device recognizer and releases the microphone stream cleanly.
  const stopOnDeviceListening = useCallback(() => {
    stopFollowRef.current?.();
    stopFollowRef.current = null;
    if (micStreamRef.current) {
      for (const track of micStreamRef.current.getTracks()) track.stop();
      micStreamRef.current = null;
    }
    setListening(false);
  }, []);

  // Stop on-device listening if the component unmounts.
  useEffect(() => {
    return () => {
      stopOnDeviceListening();
    };
  }, [stopOnDeviceListening]);

  const allSteps = useMemo(() => stepsFor(state, channels), [state, channels]);
  const currentStep = useMemo(() => nextStep(state, channels), [state, channels]);
  const answeredCount = useMemo(() => allSteps.filter((step) => isStepAnswered(state, step)).length, [allSteps, state]);
  const progress = allSteps.length > 0 ? answeredCount / allSteps.length : 1;
  const stepPart = currentStep ? splitStep(currentStep) : null;
  const isPairStep = Boolean(stepPart && !stepPart.shape && (stepPart.base === "time" || stepPart.base === "voice"));
  const ownVoiceSelected = usesOwnVoice(state);

  // Sync wheel display when state answers change (for example via typed text like "the wide one 12 minutes").
  useEffect(() => {
    setWheelValues((prev) => ({
      tall: state.answers.time_tall ?? prev.tall,
      wide: state.answers.time_wide ?? prev.wide,
    }));
  }, [state.answers.time_tall, state.answers.time_wide]);

  const selectedChannel = useMemo(
    () => (state.answers.channel && state.answers.channel !== NO_CHANNEL ? channels.find((c) => c.slug === state.answers.channel) ?? null : null),
    [channels, state.answers.channel],
  );

  const activeChannelForBackdrop = hoverChannel ?? selectedChannel;
  const activeLookForBackdrop: StartLook =
    hoverLook ??
    (hoverChannel ? channelPreviewLook(hoverChannel) : null) ??
    state.answers.look ??
    (selectedChannel ? channelPreviewLook(selectedChannel) : "cine");

  const commitState = useCallback((updater: (prev: StartState) => StartState) => {
    setError(null);
    setHoverLook(null);
    setHoverChannel(null);
    setState((prev) => updater(pushHistory(prev)));
  }, []);

  const handleBack = useCallback(() => {
    setError(null);
    setHoverLook(null);
    setHoverChannel(null);
    const prev = popHistory(state);
    if (!prev) {
      onExit();
      return;
    }
    setState(prev);
  }, [onExit, state]);

  const toggleShape = useCallback((shape: StartShape) => {
    setError(null);
    setState((prev) => {
      const has = prev.formats.includes(shape);
      const formats: StartShape[] = (["tall", "wide"] as const).filter((f) => (f === shape ? !has : prev.formats.includes(f)));
      return { ...prev, formats, note: "" };
    });
  }, []);

  const confirmShapes = useCallback(() => {
    if (state.formats.length === 0) return;
    setState((prev) => {
      const withHistory = pushHistory({ ...prev, formats: [] });
      const answers = { ...prev.answers, shape: "ok" as const };
      if (prev.pendingVoice) {
        for (const f of prev.formats) {
          answers[f === "tall" ? "voice_tall" : "voice_wide"] = prev.pendingVoice;
        }
      }
      return {
        ...withHistory,
        formats: prev.formats,
        answers: applyChannelLook(answers, channels),
        pendingVoice: undefined,
        note: "",
      };
    });
  }, [channels, state.formats.length]);

  const pickSingleTime = useCallback(
    (shape: StartShape, sec: number) => {
      commitState((prev) => ({
        ...prev,
        answers: { ...prev.answers, [shape === "tall" ? "time_tall" : "time_wide"]: sec },
        note: "",
      }));
    },
    [commitState],
  );

  const pickPairTime = useCallback(() => {
    commitState((prev) => ({
      ...prev,
      answers: {
        ...prev.answers,
        time_tall: Math.min(SHORT_MAX_SEC, wheelValues.tall),
        time_wide: wheelValues.wide,
      },
      note: "",
    }));
  }, [commitState, wheelValues.tall, wheelValues.wide]);

  const pickSingleVoice = useCallback(
    (shape: StartShape, voice: StartVoice) => {
      commitState((prev) => ({
        ...prev,
        answers: { ...prev.answers, [shape === "tall" ? "voice_tall" : "voice_wide"]: voice },
        note: "",
      }));
    },
    [commitState],
  );

  const [pairVoiceDraft, setPairVoiceDraft] = useState<Partial<Record<StartShape, StartVoice>>>({});
  useEffect(() => {
    if (currentStep === "voice") {
      setPairVoiceDraft({
        tall: state.answers.voice_tall,
        wide: state.answers.voice_wide,
      });
    }
  }, [currentStep, state.answers.voice_tall, state.answers.voice_wide]);

  const confirmPairVoice = useCallback(() => {
    if (!pairVoiceDraft.tall || !pairVoiceDraft.wide) return;
    commitState((prev) => ({
      ...prev,
      answers: {
        ...prev.answers,
        voice_tall: pairVoiceDraft.tall,
        voice_wide: pairVoiceDraft.wide,
      },
      note: "",
    }));
  }, [commitState, pairVoiceDraft.tall, pairVoiceDraft.wide]);

  const pickChannel = useCallback(
    (slug: string) => {
      commitState((prev) => {
        const nextAnswers = applyChannelLook({ ...prev.answers, channel: slug }, channels);
        if (!channelFixedLook(slug, channels)) {
          delete nextAnswers.look;
        }
        return { ...prev, answers: nextAnswers, note: "" };
      });
    },
    [channels, commitState],
  );

  const pickLook = useCallback(
    (look: StartLook) => {
      commitState((prev) => ({
        ...prev,
        answers: { ...prev.answers, look },
        note: "",
      }));
    },
    [commitState],
  );

  const confirmGuess = useCallback(() => {
    commitState((prev) => ({
      ...prev,
      answers: { ...prev.answers, guess: "ok" },
      note: "",
    }));
  }, [commitState]);

  const pickMode = useCallback(
    (mode: StartMode) => {
      commitState((prev) => ({
        ...prev,
        answers: { ...prev.answers, mode },
        note: "",
      }));
    },
    [commitState],
  );

  // Handles free-text input from the bottom bar.
  const submitSayText = useCallback(
    (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      setSayText("");
      setError(null);
      setState((prev) => {
        const withHistory = pushHistory(prev);
        const { state: parsed, matched } = parseStartInput(trimmed, withHistory, currentStep, channels);
        if (!matched) {
          return { ...prev, note: NOT_SURE_NOTE };
        }
        return parsed;
      });
    },
    [channels, currentStep],
  );

  // Toggles Studio's on-device speech recognizer (/api/voice-booth/follow); no audio leaves this computer.
  const toggleSpeech = useCallback(async () => {
    if (!followAvailable) return;
    if (listening) {
      const heard = heardTextRef.current.trim();
      heardTextRef.current = "";
      stopOnDeviceListening();
      if (heard) submitSayText(heard);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micStreamRef.current = stream;
      heardTextRef.current = "";
      setListening(true);
      stopFollowRef.current = followVoiceOnDevice(
        stream,
        () => {
          setListening(true);
        },
        (words) => {
          const clean = words.trim();
          if (!clean) return;
          heardTextRef.current = clean;
          setSayText(clean);
          setLiveChars((n) => n + 3);
        },
        (reason) => {
          stopOnDeviceListening();
          setState((prev) => ({ ...prev, note: reason }));
        },
      );
    } catch (err) {
      stopOnDeviceListening();
      setState((prev) => ({
        ...prev,
        note: err instanceof Error ? err.message : "Could not open the microphone.",
      }));
    }
  }, [followAvailable, listening, stopOnDeviceListening, submitSayText]);

  // Number keys 1-4 select cards on card-based steps when not typing in an input.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (document.activeElement as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (!/^[1-4]$/.test(e.key)) return;
      const idx = Number(e.key) - 1;
      if (currentStep === "shape") {
        const shapes: StartShape[] = ["tall", "wide"];
        if (shapes[idx]) {
          e.preventDefault();
          toggleShape(shapes[idx]);
        }
      } else if (currentStep === "voice_tall" || currentStep === "voice_wide") {
        const option = VOICE_OPTIONS[idx];
        if (option) {
          e.preventDefault();
          pickSingleVoice(currentStep === "voice_tall" ? "tall" : "wide", option.id);
        }
      } else if (currentStep === "channel") {
        const allCh = [...channels.map((c) => c.slug), NO_CHANNEL];
        if (allCh[idx]) {
          e.preventDefault();
          pickChannel(allCh[idx]);
        }
      } else if (currentStep === "look") {
        const option = LOOK_OPTIONS[idx];
        if (option) {
          e.preventDefault();
          pickLook(option.id);
        }
      } else if (currentStep === "mode") {
        const modes: StartMode[] = ["show", "auto"];
        if (modes[idx]) {
          e.preventDefault();
          pickMode(modes[idx]);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [channels, currentStep, pickChannel, pickLook, pickMode, pickSingleVoice, toggleShape]);

  // Hands all collected answers over to /api/projects/new and starts work for both one-model and team setups.
  const handleMakeFilm = useCallback(async () => {
    if (submitting) return;
    stopOnDeviceListening();
    setSubmitting(true);
    setError(null);
    try {
      const submission = buildStartSubmission(state, channels, storyboardFiles.length);
      const created = await startFilm(state.text, submission.vision, filmIds, storyboardFiles, {
        storyboardMode: submission.storyboardMode,
      });
      await onStarted(created, agent ? submission.teamWish : null, "story", {
        scriptAccepted: submission.scriptAccepted,
        storyboardMode: submission.storyboardMode,
        isPastedScript: submission.isPastedScript,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }, [agent, channels, filmIds, onStarted, state, stopOnDeviceListening, storyboardFiles, submitting]);

  const dockFormats = state.formats;
  const liveTick = Math.floor(liveChars / 9);
  const sayPlaceholder =
    stepPart?.base === "time"
      ? stepPart.shape
        ? "Or type it: about 30 seconds"
        : "Or type it: 30 seconds and 6 minutes"
      : "Or say it in your own words...";

  const fishMessage = state.note || "";
  const channelCardCount = channels.length + 1;
  const channelGridClass =
    channelCardCount === 1
      ? "sc-cards sc-cards-one"
      : channelCardCount === 2
        ? "sc-cards sc-cards-two"
        : channelCardCount === 3
          ? "sc-cards sc-cards-three"
          : "sc-cards";

  const modeCards: ReadonlyArray<{ id: StartMode; title: string; subtitle: string; road: readonly string[] }> = ownVoiceSelected
    ? [
        {
          id: "show",
          title: "Show me the storyboard once",
          subtitle: "You record, then look once before the film is drawn",
          road: ["Script", "You record", "You look", "Film"],
        },
        {
          id: "auto",
          title: "Auto: run to the end",
          subtitle: "You record, then find it finished",
          road: ["Script", "You record", "Storyboard", "Film"],
        },
      ]
    : [
        {
          id: "show",
          title: "Show me the storyboard once",
          subtitle: "I stop one time, before the film is drawn",
          road: ["Script", "You look", "Film"],
        },
        {
          id: "auto",
          title: "Auto: run to the end",
          subtitle: state.script
            ? "Runs straight through, then waits at Export"
            : "You say yes to the script, then find it finished",
          road: state.script ? ["Your script", "Storyboard", "Film"] : ["You say yes", "Storyboard", "Film"],
        },
      ];

  const orderChannelLabel =
    selectedChannel?.displayName ?? (state.answers.channel === NO_CHANNEL || !state.answers.channel ? "No channel yet" : state.answers.channel);

  const chipVoiceFor = (shape: StartShape): StartVoice | undefined => {
    if (currentStep === "voice") return pairVoiceDraft[shape] ?? state.answers[shape === "tall" ? "voice_tall" : "voice_wide"];
    return state.answers[shape === "tall" ? "voice_tall" : "voice_wide"];
  };

  const chipTimeFor = (shape: StartShape): string => {
    if (state.script) return "";
    const saved = state.answers[shape === "tall" ? "time_tall" : "time_wide"];
    if (typeof saved === "number") return formatMmSs(saved);
    if (currentStep === "time" || currentStep === `time_${shape}`) {
      return wheelValid[shape] ? formatMmSs(wheelValues[shape]) : "";
    }
    return "";
  };

  return (
    <div
      className={`sc-root${dockFormats.length > 0 ? " sc-has-dock" : ""}`}
      data-testid="start-conversation"
      data-step={currentStep ?? "order"}
    >
      <StartStageBackdrop
        formats={dockFormats}
        look={activeLookForBackdrop}
        channel={activeChannelForBackdrop}
        progress={progress}
        liveTick={liveTick}
      />
      <div className="sc-veil" aria-hidden="true" />

      <section ref={frontRef} tabIndex={-1} className="sc-front outline-none" aria-label="Film setup">
        <div className={`sc-panel${isPairStep ? " sc-has-pair" : ""}`}>
          <button type="button" className="sc-back" onClick={handleBack} data-testid="start-back-btn">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back
          </button>

          <div className="sc-ack">
            <Goldfish className="h-12 w-12" />
            {fishMessage ? (
              <span
                className={`sc-ack-msg${fishMessage.includes("3 minutes") ? " is-alert" : ""}`}
                role="status"
                data-testid="start-fish-message"
              >
                {fishMessage}
              </span>
            ) : null}
          </div>

          <h2 className="sc-heading">{questionHeading(currentStep, state)}</h2>

          <div className="sc-slot">
            {currentStep === "shape" ? (
              <>
                <div className="sc-cards sc-cards-two">
                  {(
                    [
                      { id: "tall" as const, title: "Tall", subtitle: "A Short, for phones", w: 92, h: 163 },
                      { id: "wide" as const, title: "Wide", subtitle: "A film for YouTube", w: 228, h: 128 },
                    ] as const
                  ).map((item, idx) => {
                    const selected = state.formats.includes(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`sc-card${selected ? " is-on" : ""}`}
                        style={{ "--sc-k": idx } as React.CSSProperties}
                        aria-pressed={selected}
                        data-testid={`start-shape-${item.id}`}
                        onClick={() => toggleShape(item.id)}
                      >
                        <span className="sc-card-check" aria-hidden="true">
                          <Check className="h-4 w-4" strokeWidth={3} />
                        </span>
                        <span className="sc-card-pic">
                          <span className="sc-shape-thumb" style={{ width: item.w, height: item.h }}>
                            <img src={SHAPE_PREVIEW_IMAGE[item.id]} alt="" />
                          </span>
                        </span>
                        <span className="sc-card-tx">
                          <strong>{item.title}</strong>
                          <small>{item.subtitle}</small>
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="sc-nx">
                  <button
                    type="button"
                    className="sc-go"
                    disabled={state.formats.length === 0}
                    data-testid="start-continue-btn"
                    onClick={confirmShapes}
                  >
                    Continue
                  </button>
                </div>
              </>
            ) : null}

            {currentStep === "time_tall" || currentStep === "time_wide" ? (
              (() => {
                const shape: StartShape = currentStep === "time_tall" ? "tall" : "wide";
                return (
                  <>
                    <StartTimeWheel
                      shape={shape}
                      valueSec={wheelValues[shape]}
                      onChange={(sec, valid) => {
                        setWheelValues((prev) => (prev[shape] === sec ? prev : { ...prev, [shape]: sec }));
                        setWheelValid((prev) => (prev[shape] === valid ? prev : { ...prev, [shape]: valid }));
                      }}
                    />
                    <div className="sc-nx">
                      <button
                        type="button"
                        className="sc-go"
                        disabled={!wheelValid[shape]}
                        data-testid="start-take-time-btn"
                        onClick={() => pickSingleTime(shape, wheelValues[shape])}
                      >
                        <Check className="h-4 w-4" aria-hidden="true" />
                        Take {formatMmSs(wheelValues[shape])}
                      </button>
                    </div>
                  </>
                );
              })()
            ) : null}

            {currentStep === "time" ? (
              <>
                <div className="sc-pair">
                  {(["tall", "wide"] as const).map((shape) => (
                    <section key={shape} className="sc-half">
                      <div className="sc-half-head">
                        <i className={`sc-shape-icon is-${shape}`} aria-hidden="true" />
                        <strong>{SHAPE_NAMES[shape]}</strong>
                      </div>
                      <StartTimeWheel
                        shape={shape}
                        valueSec={wheelValues[shape]}
                        onChange={(sec, valid) => {
                          setWheelValues((prev) => (prev[shape] === sec ? prev : { ...prev, [shape]: sec }));
                          setWheelValid((prev) => (prev[shape] === valid ? prev : { ...prev, [shape]: valid }));
                        }}
                      />
                    </section>
                  ))}
                </div>
                <div className="sc-nx">
                  <button
                    type="button"
                    className="sc-go"
                    disabled={!wheelValid.tall || !wheelValid.wide}
                    data-testid="start-take-time-btn"
                    onClick={pickPairTime}
                  >
                    <Check className="h-4 w-4" aria-hidden="true" />
                    Take {formatMmSs(wheelValues.tall)} and {formatMmSs(wheelValues.wide)}
                  </button>
                </div>
              </>
            ) : null}

            {currentStep === "voice_tall" || currentStep === "voice_wide" ? (
              (() => {
                const shape: StartShape = currentStep === "voice_tall" ? "tall" : "wide";
                const picked = state.answers[shape === "tall" ? "voice_tall" : "voice_wide"];
                return (
                  <div className="sc-cards">
                    {VOICE_OPTIONS.map((option, idx) => (
                      <button
                        key={option.id}
                        type="button"
                        className={`sc-card${picked === option.id ? " is-on" : ""}`}
                        style={{ "--sc-k": idx } as React.CSSProperties}
                        data-testid={`start-voice-${option.id}`}
                        onClick={() => pickSingleVoice(shape, option.id)}
                      >
                        <span className="sc-card-pic">
                          {option.id === "own" ? (
                            <span className="sc-mic-badge" aria-hidden="true">
                              <Mic className="h-6 w-6" />
                            </span>
                          ) : option.id === "none" ? (
                            <VolumeX className="h-9 w-9 text-ink-soft" aria-hidden="true" />
                          ) : (
                            <VoiceWave count={17} studio={option.id === "studio"} />
                          )}
                        </span>
                        <span className="sc-card-tx">
                          <strong>{option.label}</strong>
                          <small>{option.subtitle}</small>
                        </span>
                      </button>
                    ))}
                  </div>
                );
              })()
            ) : null}

            {currentStep === "voice" ? (
              <>
                <div className="sc-pair">
                  {(["tall", "wide"] as const).map((shape) => (
                    <section key={shape} className="sc-half">
                      <div className="sc-half-head">
                        <i className={`sc-shape-icon is-${shape}`} aria-hidden="true" />
                        <strong>{SHAPE_NAMES[shape]}</strong>
                      </div>
                      <div className="sc-vl" role="radiogroup" aria-label={`Voice for ${SHAPE_NAMES[shape]}`}>
                        {VOICE_OPTIONS.map((option) => {
                          const selected = pairVoiceDraft[shape] === option.id;
                          return (
                            <button
                              key={option.id}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              className={`sc-vo${selected ? " is-on" : ""}`}
                              data-testid={`start-voice-${shape}-${option.id}`}
                              onClick={() => {
                                setError(null);
                                setPairVoiceDraft((prev) => ({ ...prev, [shape]: option.id }));
                              }}
                            >
                              <span className={`sc-vp${option.id === "own" ? " is-own" : ""}`} aria-hidden="true">
                                {option.id === "own" ? (
                                  <Mic className="h-4 w-4" />
                                ) : option.id === "none" ? (
                                  <VolumeX className="h-4 w-4" />
                                ) : (
                                  <VoiceWave count={7} studio={option.id === "studio"} />
                                )}
                              </span>
                              <span className="sc-vo-tx">
                                <strong>{option.label}</strong>
                                <small>{option.pairSubtitle}</small>
                              </span>
                              <span className="sc-vo-ck" aria-hidden="true">
                                <Check className="h-3.5 w-3.5" strokeWidth={3} />
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  ))}
                </div>
                <div className="sc-nx">
                  <button
                    type="button"
                    className="sc-go"
                    disabled={!pairVoiceDraft.tall || !pairVoiceDraft.wide}
                    data-testid="start-continue-btn"
                    onClick={confirmPairVoice}
                  >
                    Continue
                  </button>
                </div>
              </>
            ) : null}

            {currentStep === "channel" ? (
              <div className={channelGridClass} data-channels-loaded={channelsLoaded ? "true" : "false"}>
                {channels.map((ch, idx) => {
                  const sampleId = ch.sampleFilmIds?.[0];
                  const fallbackImg = LOOK_PREVIEW_IMAGE[channelPreviewLook(ch)];
                  const subtitle =
                    ch.look === "cinematic-3d"
                      ? "Always Cinematic 3D"
                      : ch.description?.trim() || "Uses your channel brand";
                  const bgColour = ch.colours?.primary ?? ch.colours?.paper ?? undefined;
                  return (
                    <button
                      key={ch.slug}
                      type="button"
                      className={`sc-card${state.answers.channel === ch.slug ? " is-on" : ""}`}
                      style={{ "--sc-k": idx } as React.CSSProperties}
                      data-testid={`start-channel-${ch.slug}`}
                      onPointerEnter={() => setHoverChannel(ch)}
                      onPointerLeave={() => setHoverChannel(null)}
                      onClick={() => pickChannel(ch.slug)}
                    >
                      <span
                        className="sc-card-pic"
                        style={
                          bgColour && !sampleId && ch.look !== "cinematic-3d"
                            ? {
                                background: `radial-gradient(circle at 30% 35%, ${ch.colours?.accent ?? bgColour}, ${bgColour} 72%)`,
                              }
                            : undefined
                        }
                      >
                        {sampleId || ch.look === "cinematic-3d" || !bgColour ? (
                          <img
                            src={sampleId ? `/api/films/${encodeURIComponent(sampleId)}/picture` : fallbackImg}
                            alt=""
                            onError={(e) => {
                              const img = e.currentTarget;
                              if (img.src !== fallbackImg) img.src = fallbackImg;
                            }}
                          />
                        ) : null}
                      </span>
                      <span className="sc-card-tx">
                        <strong>{ch.displayName}</strong>
                        <small>{subtitle}</small>
                      </span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  className={`sc-card${state.answers.channel === NO_CHANNEL ? " is-on" : ""}`}
                  style={{ "--sc-k": channels.length } as React.CSSProperties}
                  data-testid="start-channel-none"
                  onClick={() => pickChannel(NO_CHANNEL)}
                >
                  <span className="sc-card-pic">
                    <Grid2x2 className="h-9 w-9 text-ink-soft" aria-hidden="true" />
                  </span>
                  <span className="sc-card-tx">
                    <strong>No channel yet</strong>
                    <small>You choose the look next</small>
                  </span>
                </button>
              </div>
            ) : null}

            {currentStep === "look" ? (
              <div className="sc-cards">
                {LOOK_OPTIONS.map((option, idx) => (
                  <button
                    key={option.id}
                    type="button"
                    className={`sc-card${state.answers.look === option.id ? " is-on" : ""}`}
                    style={{ "--sc-k": idx } as React.CSSProperties}
                    data-testid={`start-look-${option.id}`}
                    onPointerEnter={() => setHoverLook(option.id)}
                    onPointerLeave={() => setHoverLook(null)}
                    onFocus={() => setHoverLook(option.id)}
                    onBlur={() => setHoverLook(null)}
                    onClick={() => pickLook(option.id)}
                  >
                    <span className="sc-card-pic">
                      <img src={LOOK_PREVIEW_IMAGE[option.id]} alt="" />
                    </span>
                    <span className="sc-card-tx">
                      <strong>{option.label}</strong>
                      <small>{option.subtitle}</small>
                    </span>
                  </button>
                ))}
              </div>
            ) : null}

            {currentStep === "guess" ? (
              <div className="sc-guess">
                <label>
                  <span>Who it is for</span>
                  <input
                    value={state.guess.who}
                    maxLength={MAX_ANSWER_CHARS}
                    data-testid="start-guess-who"
                    onChange={(e) => setState((prev) => ({ ...prev, guess: { ...prev.guess, who: e.target.value } }))}
                  />
                </label>
                <label>
                  <span>What they feel</span>
                  <input
                    value={state.guess.feel}
                    maxLength={MAX_ANSWER_CHARS}
                    data-testid="start-guess-feel"
                    onChange={(e) => setState((prev) => ({ ...prev, guess: { ...prev.guess, feel: e.target.value } }))}
                  />
                </label>
                <label>
                  <span>Music</span>
                  <input
                    value={state.guess.music}
                    maxLength={MAX_ANSWER_CHARS}
                    data-testid="start-guess-music"
                    onChange={(e) => setState((prev) => ({ ...prev, guess: { ...prev.guess, music: e.target.value } }))}
                  />
                </label>
                <div className="sc-nx">
                  <button type="button" className="sc-go" data-testid="start-guess-ok-btn" onClick={confirmGuess}>
                    Sounds right
                  </button>
                </div>
              </div>
            ) : null}

            {currentStep === "mode" ? (
              <div className="sc-cards sc-cards-mode">
                {modeCards.map((card, idx) => (
                  <button
                    key={card.id}
                    type="button"
                    className={`sc-card${state.answers.mode === card.id ? " is-on" : ""}`}
                    style={{ "--sc-k": idx } as React.CSSProperties}
                    data-testid={`start-mode-${card.id}`}
                    onClick={() => pickMode(card.id)}
                  >
                    <span className="sc-card-pic">
                      <ModeRoad steps={card.road} />
                    </span>
                    <span className="sc-card-tx">
                      <strong>{card.title}</strong>
                      <small>{card.subtitle}</small>
                    </span>
                  </button>
                ))}
              </div>
            ) : null}

            {currentStep === null ? (
              <div className="sc-order" data-testid="start-order-card">
                <dl>
                  <dt>{state.script ? "Your script" : "Your idea"}</dt>
                  <dd>{state.text.length > 90 ? `${state.text.slice(0, 90)}...` : state.text || "From your storyboard"}</dd>
                  {state.formats.map((shape) => {
                    const lengthPart = state.script
                      ? "As long as your script"
                      : formatMmSs(state.answers[shape === "tall" ? "time_tall" : "time_wide"] ?? DEFAULT_WHEEL_SEC[shape]);
                    const voicePart = voiceLabel(state.answers[shape === "tall" ? "voice_tall" : "voice_wide"]);
                    return (
                      <div key={shape} className="contents">
                        <dt>{SHAPE_NAMES[shape]}</dt>
                        <dd>{[lengthPart, voicePart].filter(Boolean).join(", ")}</dd>
                      </div>
                    );
                  })}
                  <dt>Channel</dt>
                  <dd>{orderChannelLabel}</dd>
                  <dt>Look</dt>
                  <dd>{lookLabel(state.answers.look)}</dd>
                  {storyboardFiles.length > 0 ? (
                    <>
                      <dt>Storyboard</dt>
                      <dd>{storyboardFiles.length} {storyboardFiles.length === 1 ? "picture" : "pictures"}</dd>
                    </>
                  ) : null}
                  <dt>I stop for</dt>
                  <dd>{stopSummaryText(state)}</dd>
                </dl>
                {error ? (
                  <div className="px-5 pb-3">
                    <Note tone="danger">{error}</Note>
                  </div>
                ) : null}
                <div className="sc-order-ft">
                  <button
                    type="button"
                    className="sc-go"
                    disabled={submitting}
                    data-testid="start-make-film-btn"
                    onClick={() => void handleMakeFilm()}
                  >
                    {submitting ? <Spinner /> : <ArrowRight className="h-4 w-4" aria-hidden="true" />}
                    {state.formats.length > 1 ? "Make both films" : "Make the film"}
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          <form
            className="sc-say"
            onSubmit={(e) => {
              e.preventDefault();
              submitSayText(sayText);
            }}
          >
            {agent ? (
              <TeamButton
                who={shownWho}
                team={team}
                seat={seat}
                trouble={trouble}
                connections={connections}
                compact
                onOpen={onOpenTeam}
              />
            ) : null}
            <input
              aria-label="Say it in your own words"
              placeholder={sayPlaceholder}
              value={sayText}
              data-testid="start-say-input"
              onChange={(e) => {
                setSayText(e.target.value);
                setLiveChars((n) => n + 1);
              }}
            />
            {followAvailable ? (
              <button
                type="button"
                className={`sc-spk${listening ? " is-live" : ""}`}
                aria-label={listening ? "Stop listening" : "Speak"}
                title={listening ? "Stop listening" : "Speak on this computer"}
                aria-pressed={listening}
                data-testid="start-speak-btn"
                onClick={() => void toggleSpeech()}
              >
                <Mic className="h-4 w-4" aria-hidden="true" />
              </button>
            ) : null}
            <button type="submit" className="sc-send" aria-label="Send" data-testid="start-say-send">
              <ArrowUp className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>

          <span className="sc-dots" role="img" aria-label={`${answeredCount} of ${allSteps.length} answered`}>
            {allSteps.map((step, idx) => (
              <i key={step} className={idx < answeredCount ? "is-filled" : undefined} />
            ))}
          </span>
        </div>
      </section>

      {dockFormats.length > 0 ? (
        <div className="sc-dock" data-testid="start-dock">
          {dockFormats.map((shape) => {
            const timeText = chipTimeFor(shape);
            const voice = chipVoiceFor(shape);
            return (
              <div key={shape} className="sc-chip" data-testid={`start-chip-${shape}`}>
                <span className="sc-chip-nm">
                  <i className={`is-${shape}`} aria-hidden="true" />
                  {SHAPE_NAMES[shape]}
                </span>
                {timeText ? <span className="sc-chip-time">{timeText}</span> : null}
                {voice ? (
                  <div className="sc-chip-voice">
                    <span
                      className={`sc-chip-voice-icon${voice === "own" ? " text-select" : voice === "none" ? " text-ink-soft" : " text-success"}`}
                      aria-hidden="true"
                    >
                      {voice === "own" ? (
                        <Mic className="h-4 w-4" />
                      ) : voice === "none" ? (
                        <VolumeX className="h-4 w-4" />
                      ) : (
                        <VoiceWave count={12} studio />
                      )}
                    </span>
                    <p>
                      <strong>
                        {voice === "own"
                          ? "You record it"
                          : voice === "clone"
                            ? "Your cloned voice"
                            : voice === "studio"
                              ? "A Studio voice"
                              : "No voice"}
                      </strong>
                      {voice === "own" ? "On the recording page" : voice === "none" ? "Music and words" : null}
                    </p>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
