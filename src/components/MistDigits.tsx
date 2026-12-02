import { useEffect, useState } from "react";

interface MistDigitsProps {
  value: string;
  className?: string;
}

interface CharCell {
  slotKey: string;
  curr: string;
  prev: string | null;
  flipKey: number;
}

interface MistState {
  value: string;
  cells: CharCell[];
}

const MIST_SETTLE_MS = 480;

/**
 * Assign deterministic slot keys per colon-separated segment, right-aligned within
 * each segment so hour width changes (9:42 -> 10:42) or toggling seconds
 * (3:42 -> 3:42:05) never shift or re-animate unchanged digits or colons.
 */
function buildSlottedChars(value: string): Array<{ slotKey: string; ch: string }> {
  const segments = value.split(":");
  const result: Array<{ slotKey: string; ch: string }> = [];

  segments.forEach((seg, segIdx) => {
    const chars = Array.from(seg);
    chars.forEach((ch, idx) => {
      const rightOffset = chars.length - 1 - idx;
      result.push({ slotKey: `s${segIdx}-r${rightOffset}`, ch });
    });
    if (segIdx < segments.length - 1) {
      result.push({ slotKey: `sep-${segIdx}`, ch: ":" });
    }
  });

  return result;
}

function createInitialCells(value: string): CharCell[] {
  return buildSlottedChars(value).map(({ slotKey, ch }) => ({
    slotKey,
    curr: ch,
    prev: null,
    flipKey: 0,
  }));
}

function transitionCells(existing: CharCell[], nextValue: string): CharCell[] {
  const prevBySlot = new Map<string, CharCell>();
  for (const cell of existing) {
    prevBySlot.set(cell.slotKey, cell);
  }

  return buildSlottedChars(nextValue).map(({ slotKey, ch }) => {
    const prevCell = prevBySlot.get(slotKey);
    if (!prevCell) {
      return { slotKey, curr: ch, prev: "", flipKey: 1 };
    }
    if (prevCell.curr === ch) {
      // Unchanged slot — preserve cell untouched so it never blurs or re-animates
      return prevCell;
    }
    return {
      slotKey,
      curr: ch,
      prev: prevCell.curr,
      flipKey: prevCell.flipKey + 1,
    };
  });
}

export function MistDigits({ value, className = "" }: MistDigitsProps) {
  const [state, setState] = useState<MistState>(() => ({
    value,
    cells: createInitialCells(value),
  }));

  // Derive changed slots synchronously during render to avoid 1-frame stale flashes
  if (state.value !== value) {
    setState({
      value,
      cells: transitionCells(state.cells, value),
    });
  }

  const hasActiveMist = state.cells.some((c) => c.prev !== null);

  useEffect(() => {
    if (!hasActiveMist) return;
    const settledValue = state.value;
    const timer = window.setTimeout(() => {
      setState((curr) => {
        if (curr.value !== settledValue) return curr;
        if (!curr.cells.some((c) => c.prev !== null)) return curr;
        return {
          ...curr,
          cells: curr.cells.map((c) => (c.prev !== null ? { ...c, prev: null } : c)),
        };
      });
    }, MIST_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [hasActiveMist, state.value]);

  return (
    <span className={`mist-digits ${className}`.trim()} aria-label={value}>
      {state.cells.map((cell) => (
        <span key={cell.slotKey} className="mist-cell" aria-hidden="true">
          {cell.prev !== null && cell.prev !== "" && (
            <span key={`out-${cell.flipKey}`} className="mist-out">
              {cell.prev}
            </span>
          )}
          <span
            key={`in-${cell.flipKey}`}
            className={cell.prev !== null ? "mist-in" : undefined}
          >
            {cell.curr}
          </span>
        </span>
      ))}
    </span>
  );
}
