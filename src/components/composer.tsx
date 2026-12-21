import { useEffect, useRef } from 'react';
import { ArrowUp, Square } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';

/**
 * Large conversational input. Enter sends, Shift+Enter adds a line. While an answer is being
 * written the send button becomes Stop.
 */
export function Composer({ value, onChange, onSend, onStop, busy, disabled, placeholder, autoFocus, className, label = 'Describe your film' }: {
  value: string; onChange: (v: string) => void; onSend: () => void; onStop?: () => void; busy?: boolean; disabled?: boolean;
  placeholder?: string; autoFocus?: boolean; className?: string; label?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
  }, [value]);
  const canSend = value.trim().length > 0 && !busy && !disabled;
  return (
    <form
      className={cn('relative rounded-2xl border bg-card shadow-lg shadow-black/5 transition focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/20', className)}
      onSubmit={(e) => { e.preventDefault(); if (canSend) onSend(); }}
    >
      <label className="sr-only" htmlFor="composer-input">{label}</label>
      <textarea
        id="composer-input"
        ref={ref}
        value={value}
        autoFocus={autoFocus}
        disabled={disabled}
        rows={2}
        maxLength={4000}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (canSend) onSend(); }
        }}
        className="block max-h-[260px] w-full resize-none bg-transparent px-4 pb-12 pt-4 text-[15px] leading-relaxed outline-none placeholder:text-muted-foreground/70 disabled:opacity-60"
      />
      <div className="absolute bottom-2.5 right-2.5 flex items-center gap-2">
        {busy && onStop ? (
          <Button type="button" size="icon" variant="secondary" className="rounded-full" onClick={onStop} aria-label="Stop generating" title="Stop">
            <Square className="fill-current" />
          </Button>
        ) : (
          <Button type="submit" size="icon" className="rounded-full" disabled={!canSend} aria-label="Send" title="Send (Enter)">
            <ArrowUp />
          </Button>
        )}
      </div>
    </form>
  );
}
