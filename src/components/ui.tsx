import type { ButtonHTMLAttributes, ReactNode } from "react";

export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}

export const inputClass =
  "h-12 w-full rounded-[10px] border border-gray-200 bg-white px-3 text-base text-navy-900 " +
  "placeholder:text-gray-600/60 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 " +
  "disabled:bg-gray-50";

type Variant = "primary" | "secondary" | "ghost" | "danger";

const variants: Record<Variant, string> = {
  primary: "bg-navy-900 text-white hover:bg-navy-700 disabled:opacity-50",
  secondary: "border border-gray-200 bg-white text-navy-900 hover:bg-gray-50 disabled:opacity-50",
  ghost: "text-blue-600 hover:bg-blue-50 disabled:opacity-50",
  danger: "border border-danger/30 bg-white text-danger hover:bg-danger-bg disabled:opacity-50",
};

export function Button({
  variant = "primary",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      {...props}
      className={cx(
        "inline-flex h-12 min-w-11 items-center justify-center gap-2 rounded-[10px] px-5 font-medium transition-colors",
        variants[variant],
        className,
      )}
    />
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("rounded-[12px] border border-gray-200 bg-white p-4", className)}>{children}</div>;
}

export function Field({
  label,
  hint,
  error,
  htmlFor,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-sm font-medium text-navy-900">
        {label}
      </label>
      {children}
      {hint && !error && <p className="text-sm text-gray-600">{hint}</p>}
      {error && (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

type Tone = "info" | "success" | "warning" | "danger";
const tones: Record<Tone, string> = {
  info: "bg-blue-50 text-navy-900",
  success: "bg-success-bg text-success",
  warning: "bg-warning-bg text-warning",
  danger: "bg-danger-bg text-danger",
};

export function Notice({ tone = "info", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <div className={cx("rounded-[10px] px-4 py-3 text-sm", tones[tone])} role={tone === "danger" ? "alert" : "status"}>
      {children}
    </div>
  );
}

export function Badge({ tone = "info", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={cx("inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium", tones[tone])}>
      {children}
    </span>
  );
}

export function PageShell({ children }: { children: ReactNode }) {
  return <main className="mx-auto w-full max-w-md flex-1 px-4 pb-28 pt-6">{children}</main>;
}

export function StepTitle({ eyebrow, title, intro }: { eyebrow?: string; title: string; intro?: ReactNode }) {
  return (
    <header className="mb-6 space-y-2">
      {eyebrow && <p className="text-sm font-medium text-blue-600">{eyebrow}</p>}
      <h1 className="text-2xl font-semibold leading-tight text-navy-900">{title}</h1>
      {intro && <p className="text-gray-600">{intro}</p>}
    </header>
  );
}

/** Sticky bottom action bar — primary action within thumb reach. */
export function ActionBar({ children }: { children: ReactNode }) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-10 border-t border-gray-200 bg-white/95 backdrop-blur">
      <div className="mx-auto flex w-full max-w-md gap-3 px-4 py-3">{children}</div>
    </div>
  );
}
