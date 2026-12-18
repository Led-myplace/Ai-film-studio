import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap [&_svg]:size-3', {
  variants: {
    variant: {
      default: 'border-transparent bg-primary/15 text-primary',
      secondary: 'border-transparent bg-secondary text-secondary-foreground',
      outline: 'text-muted-foreground',
      success: 'border-transparent bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
      warning: 'border-transparent bg-amber-500/15 text-amber-600 dark:text-amber-400',
      danger: 'border-transparent bg-red-500/15 text-red-600 dark:text-red-400',
      purple: 'border-transparent bg-violet-500/15 text-violet-600 dark:text-violet-400',
    },
  },
  defaultVariants: { variant: 'default' },
});

export function Badge({ className, variant, ...p }: React.HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ variant }), className)} {...p} />;
}
