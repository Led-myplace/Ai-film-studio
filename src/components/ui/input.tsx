import * as React from 'react';
import { cn } from '@/lib/utils';

const field = 'flex w-full rounded-lg border border-input bg-background/60 px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50 transition-colors';

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, ...p }, ref) => (
  <input ref={ref} className={cn(field, 'h-10', className)} {...p} />
));
Input.displayName = 'Input';

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...p }, ref) => (
  <textarea ref={ref} className={cn(field, 'min-h-[90px] resize-y', className)} {...p} />
));
Textarea.displayName = 'Textarea';

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(({ className, children, ...p }, ref) => (
  <select ref={ref} className={cn(field, 'h-10 pr-8 cursor-pointer', className)} {...p}>
    {children}
  </select>
));
Select.displayName = 'Select';

export const Label = ({ className, ...p }: React.LabelHTMLAttributes<HTMLLabelElement>) => (
  <label className={cn('text-sm font-medium leading-none text-foreground/90', className)} {...p} />
);

const LABELABLE = new Set<unknown>([Input, Textarea, Select, 'input', 'textarea', 'select']);

/** Label + control. When the child is a single form control, the label is linked to it for accessibility. */
export function Field({ label, hint, children, className }: { label: string; hint?: string; children: React.ReactNode; className?: string }) {
  const autoId = React.useId();
  const hintId = `${autoId}-hint`;
  let control = children;
  let forId: string | undefined;
  if (React.isValidElement<{ id?: string; 'aria-describedby'?: string }>(children) && LABELABLE.has(children.type)) {
    forId = children.props.id ?? autoId;
    control = React.cloneElement(children, { id: forId, 'aria-describedby': hint ? hintId : undefined });
  }
  return (
    <div className={cn('space-y-1.5', className)}>
      {forId ? <Label htmlFor={forId}>{label}</Label> : <div className="text-sm font-medium leading-none text-foreground/90">{label}</div>}
      {control}
      {hint && <p id={hintId} className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
