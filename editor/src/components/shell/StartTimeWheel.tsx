/**
 * File Description: Accessible minutes-and-seconds drum wheel for choosing a film's length by scroll, mouse drag, click, or arrow keys. Enforces the 3-minute Short limit with a plain rule message and smooth snap-back while leaving wide films unrestricted.
 * Inputs and outputs: shape ("tall" | "wide"), current seconds, and onChange callback -> two spinbutton scroll columns and a rule line.
 * Used by: editor/src/components/shell/StartConversation.tsx.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MIN_LENGTH_SEC, SHORT_MAX_SEC, type StartShape } from "./startConversationState";

export interface StartTimeWheelProps {
  shape: StartShape;
  valueSec: number;
  onChange: (sec: number, valid: boolean) => void;
}

const SECONDS_VALUES = Array.from({ length: 12 }, (_, i) => i * 5);
const SHORT_MINUTES = [0, 1, 2, 3, 4, 5];
const WIDE_MINUTES = Array.from({ length: 181 }, (_, i) => i);

/** Scrollable, draggable, keyboard-accessible minutes and seconds picker. */
export function StartTimeWheel({ shape, valueSec, onChange }: StartTimeWheelProps) {
  const isShort = shape === "tall";
  const maxSec = isShort ? SHORT_MAX_SEC : Number.POSITIVE_INFINITY;
  const minutes = useMemo(() => (isShort ? SHORT_MINUTES : WIDE_MINUTES), [isShort]);
  const baseRule = isShort ? "A Short can be up to 3 minutes." : "As long as you like.";

  const [minIdx, setMinIdx] = useState(() => Math.max(0, minutes.indexOf(Math.floor(valueSec / 60))));
  const [secIdx, setSecIdx] = useState(() => Math.round((valueSec % 60) / 5) % 12);
  const [ruleText, setRuleText] = useState(baseRule);
  const [ruleHit, setRuleHit] = useState(false);

  const minRef = useRef<HTMLDivElement | null>(null);
  const secRef = useRef<HTMLDivElement | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const hitTimerRef = useRef<number | null>(null);
  const lastEmittedRef = useRef<number | null>(null);
  const dragRef = useRef<{ col: HTMLDivElement; y: number; startTop: number; moved: number } | null>(null);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const itemHeight = (col: HTMLDivElement | null): number => {
    const first = col?.firstElementChild as HTMLElement | null;
    return first?.offsetHeight || 66;
  };

  const scrollToIndex = useCallback((col: HTMLDivElement | null, index: number, smooth: boolean) => {
    if (!col) return;
    col.scrollTo({ top: index * itemHeight(col), behavior: smooth ? "smooth" : "instant" });
  }, []);

  const flashRule = useCallback(() => {
    setRuleText("A Short can only be 3 minutes. That is the rule.");
    setRuleHit(false);
    requestAnimationFrame(() => setRuleHit(true));
    if (hitTimerRef.current !== null) window.clearTimeout(hitTimerRef.current);
    hitTimerRef.current = window.setTimeout(() => {
      setRuleHit(false);
      setRuleText(baseRule);
    }, 3200);
  }, [baseRule]);

  // Sync scroll position on mount and when external text updates valueSec (never echoing our own scroll).
  useEffect(() => {
    if (lastEmittedRef.current === valueSec) return;
    const clamped = isShort ? Math.min(SHORT_MAX_SEC, valueSec) : valueSec;
    lastEmittedRef.current = clamped;
    const targetM = Math.max(0, Math.min(minutes.length - 1, Math.floor(clamped / 60)));
    const targetS = Math.round((clamped % 60) / 5) % 12;
    setMinIdx(targetM);
    setSecIdx(targetS);
    const id = requestAnimationFrame(() => {
      scrollToIndex(minRef.current, targetM, false);
      scrollToIndex(secRef.current, targetS, false);
    });
    return () => cancelAnimationFrame(id);
  }, [isShort, minutes.length, scrollToIndex, valueSec]);

  useEffect(() => {
    return () => {
      if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
      if (hitTimerRef.current !== null) window.clearTimeout(hitTimerRef.current);
    };
  }, []);

  const readIndices = useCallback(() => {
    const read = (col: HTMLDivElement | null, len: number, fallback: number): number => {
      if (!col) return fallback;
      const h = itemHeight(col);
      return Math.max(0, Math.min(len - 1, Math.round(col.scrollTop / h)));
    };
    const nextM = read(minRef.current, minutes.length, minIdx);
    const nextS = read(secRef.current, SECONDS_VALUES.length, secIdx);
    return { nextM, nextS };
  }, [minIdx, minutes.length, secIdx]);

  const handleScroll = useCallback(() => {
    const { nextM, nextS } = readIndices();
    setMinIdx(nextM);
    setSecIdx(nextS);
    const total = minutes[nextM] * 60 + SECONDS_VALUES[nextS];
    const valid = total >= MIN_LENGTH_SEC && total <= maxSec;
    const emitted = Math.min(total, maxSec);
    lastEmittedRef.current = emitted;
    onChangeRef.current(emitted, valid);

    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(() => {
      if (total > maxSec) {
        flashRule();
        scrollToIndex(minRef.current, 3, true);
        scrollToIndex(secRef.current, 0, true);
        setMinIdx(3);
        setSecIdx(0);
        lastEmittedRef.current = SHORT_MAX_SEC;
        onChangeRef.current(SHORT_MAX_SEC, true);
      }
    }, 170);
  }, [flashRule, maxSec, minutes, readIndices, scrollToIndex]);

  const handleKeyDown = (col: HTMLDivElement | null, count: number) => (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step || !col) return;
    e.preventDefault();
    const h = itemHeight(col);
    const current = Math.max(0, Math.min(count - 1, Math.round(col.scrollTop / h)));
    scrollToIndex(col, Math.max(0, Math.min(count - 1, current + step)), true);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse") return;
    const col = e.currentTarget;
    dragRef.current = { col, y: e.clientY, startTop: col.scrollTop, moved: 0 };
    col.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.col !== e.currentTarget) return;
    drag.moved = Math.max(drag.moved, Math.abs(e.clientY - drag.y));
    if (drag.moved > 3) {
      drag.col.classList.add("is-drag");
      drag.col.scrollTop = drag.startTop - (e.clientY - drag.y);
    }
  };

  const handlePointerUp = (count: number) => (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.col !== e.currentTarget) return;
    dragRef.current = null;
    const col = drag.col;
    const h = itemHeight(col);
    const current = Math.max(0, Math.min(count - 1, Math.round(col.scrollTop / h)));
    const target =
      drag.moved > 3
        ? current
        : Math.max(
            0,
            Math.min(
              count - 1,
              current + Math.round((e.clientY - col.getBoundingClientRect().top - col.clientHeight / 2) / h),
            ),
          );
    scrollToIndex(col, target, true);
    window.setTimeout(() => col.classList.remove("is-drag"), 350);
  };

  return (
    <div className="sc-wheel-wrap" data-testid={`time-wheel-${shape}`}>
      <div className="sc-wheel">
        <div
          ref={minRef}
          className="sc-col"
          tabIndex={0}
          role="spinbutton"
          aria-label={`${shape === "tall" ? "Short" : "Wide film"} minutes`}
          aria-valuenow={minutes[minIdx]}
          aria-valuemin={0}
          aria-valuemax={isShort ? 3 : 180}
          data-unit="min"
          onScroll={handleScroll}
          onKeyDown={(e) => handleKeyDown(e.currentTarget, minutes.length)(e)}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp(minutes.length)}
        >
          {minutes.map((m, i) => (
            <div
              key={m}
              className={`sc-col-item${i === minIdx ? " is-on" : ""}${isShort && m > 3 ? " is-no" : ""}`}
            >
              {m}
            </div>
          ))}
        </div>
        <small className="sc-wheel-unit">min</small>

        <div
          ref={secRef}
          className="sc-col"
          tabIndex={0}
          role="spinbutton"
          aria-label={`${shape === "tall" ? "Short" : "Wide film"} seconds`}
          aria-valuenow={SECONDS_VALUES[secIdx]}
          aria-valuemin={0}
          aria-valuemax={55}
          data-unit="sec"
          onScroll={handleScroll}
          onKeyDown={(e) => handleKeyDown(e.currentTarget, SECONDS_VALUES.length)(e)}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp(SECONDS_VALUES.length)}
        >
          {SECONDS_VALUES.map((s, i) => (
            <div key={s} className={`sc-col-item${i === secIdx ? " is-on" : ""}`}>
              {String(s).padStart(2, "0")}
            </div>
          ))}
        </div>
        <small className="sc-wheel-unit">sec</small>
      </div>
      <p className={`sc-rule${ruleHit ? " is-hit" : ""}`} aria-live="polite" data-testid={`time-rule-${shape}`}>
        {ruleText}
      </p>
    </div>
  );
}
