import type {
  EngineAdjustment,
  EngineAllocation,
  EngineInput,
  EngineLine,
  EngineParticipant,
} from "../types";

export function person(
  id: string,
  opts: Partial<Omit<EngineParticipant, "id">> = {},
): EngineParticipant {
  return { id, isBirthday: false, isContributor: true, attended: true, ...opts };
}

export function birthday(id: string): EngineParticipant {
  return person(id, { isBirthday: true, isContributor: false });
}

export function line(id: string, quantity: number, lineTotal: bigint, isCake = false): EngineLine {
  return { id, quantity, lineTotal, isCake };
}

export function alloc(
  id: string,
  lineId: string,
  units: number,
  memberIds: string[],
): EngineAllocation {
  return { id, lineId, units, memberIds };
}

export function charge(
  id: string,
  kind: EngineAdjustment["kind"],
  amount: bigint,
  rule: EngineAdjustment["rule"] = "proportional",
  extra: Partial<EngineAdjustment> = {},
): EngineAdjustment {
  return {
    id,
    kind,
    label: id,
    amount,
    treatment: "additive",
    scope: "receipt",
    rule,
    ...extra,
  };
}

export function outing(partial: Partial<EngineInput>): EngineInput {
  return {
    outingId: "outing-1",
    currency: "USD",
    participants: [],
    lines: [],
    allocations: [],
    adjustments: [],
    tipRateBp: 1000,
    separateCake: 0n,
    paymentUnit: 1n,
    mode: "final",
    ...partial,
  };
}
