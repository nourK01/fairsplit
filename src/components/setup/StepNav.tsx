"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "../ui";
import { SETUP_STEPS, stepHref } from "./steps";

export function StepNav({ outingId, title }: { outingId: string; title: string }) {
  const pathname = usePathname();
  const current = SETUP_STEPS.findIndex((s) => pathname.endsWith(`/setup/${s.slug}`));
  return (
    <nav aria-label="Setup steps" className="border-b border-gray-200 bg-white">
      <div className="mx-auto w-full max-w-md px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <p className="truncate text-sm font-medium text-navy-900">{title}</p>
          <p className="shrink-0 text-sm text-gray-600">
            Step {current + 1} of {SETUP_STEPS.length}
          </p>
        </div>
        <ol className="mt-2 flex gap-1.5">
          {SETUP_STEPS.map((s, i) => (
            <li key={s.slug} className="flex-1">
              <Link
                href={stepHref(outingId, s.slug)}
                aria-label={`${s.label}${i === current ? " (current step)" : ""}`}
                aria-current={i === current ? "step" : undefined}
                className={cx(
                  "block h-1.5 rounded-full",
                  i < current ? "bg-navy-900" : i === current ? "bg-blue-600" : "bg-gray-200",
                )}
              />
            </li>
          ))}
        </ol>
      </div>
    </nav>
  );
}
