import { useEffect, useRef, useState } from "react";

interface MistDigitsProps {
  value: string;
  className?: string;
}

interface CharCell {
  curr: string;
  prev: string | null;
  flipKey: number;
}

export function MistDigits({ value, className = "" }: MistDigitsProps) {
  const [cells, setCells] = useState<CharCell[]>(() =>
    Array.from(value).map((ch) => ({ curr: ch, prev: null, flipKey: 0 }))
  );
  const prevValueRef = useRef(value);

  useEffect(() => {
    if (prevValueRef.current === value) return;
    const oldChars = Array.from(prevValueRef.current);
    const nextChars = Array.from(value);
    prevValueRef.current = value;

    setCells((existing) =>
      nextChars.map((ch, idx) => {
        const old = oldChars[idx];
        const prevFlip = existing[idx]?.flipKey ?? 0;
        if (old !== undefined && old !== ch) {
          return { curr: ch, prev: old, flipKey: prevFlip + 1 };
        }
        return { curr: ch, prev: null, flipKey: prevFlip };
      })
    );
  }, [value]);

  return (
    <span className={`mist-digits ${className}`.trim()} aria-label={value}>
      {cells.map((cell, idx) => (
        <span key={`${idx}-${cell.curr === ":" ? "sep" : "d"}`} className="mist-cell" aria-hidden="true">
          {cell.prev !== null && (
            <span key={`out-${cell.flipKey}`} className="mist-out">
              {cell.prev}
            </span>
          )}
          <span key={`in-${cell.flipKey}`} className={cell.prev !== null ? "mist-in" : undefined}>
            {cell.curr}
          </span>
        </span>
      ))}
    </span>
  );
}
