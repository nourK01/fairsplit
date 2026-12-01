export const SETUP_STEPS = [
  { slug: "details", label: "Celebration" },
  { slug: "people", label: "Birthday & people" },
  { slug: "receipt", label: "Receipt" },
  { slug: "money", label: "Money" },
  { slug: "share", label: "Share" },
] as const;

export type StepSlug = (typeof SETUP_STEPS)[number]["slug"];

export function stepHref(outingId: string, slug: StepSlug) {
  return `/o/${outingId}/setup/${slug}`;
}

export function nextStep(slug: StepSlug): StepSlug | null {
  const i = SETUP_STEPS.findIndex((s) => s.slug === slug);
  return SETUP_STEPS[i + 1]?.slug ?? null;
}

export function prevStep(slug: StepSlug): StepSlug | null {
  const i = SETUP_STEPS.findIndex((s) => s.slug === slug);
  return i > 0 ? SETUP_STEPS[i - 1].slug : null;
}
