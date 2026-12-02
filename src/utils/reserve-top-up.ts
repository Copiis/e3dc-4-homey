/** Saved while the house battery is filled by raising the Notstromreserve. */
export interface ReserveTopUpJob {
    /** Battery SoC percent the plant should reach. */
    targetPercent: number
    /** Reserve watt-hours to write back when the target is reached. */
    restoreWh: number
    /** Ladeplan id. A plan may only stop its own job. */
    owner?: string
}

/** Owner of the flow card „Batterie aus dem Netz laden“. It has no Ladeplan id. */
export const FLOW_GRID_CHARGE_OWNER = 'flow-grid-charge'

/** A plan stop must not cancel a charge that another card started. */
export function reserveStopApplies(job: ReserveTopUpJob | null, owner?: string): boolean {
    if (!job) {
        return false
    }
    if (!owner) {
        return true
    }
    return job.owner === owner
}

/** SoC may sit a little under the reserve the plant was told to hold. */
export const RESERVE_TOPUP_SOC_TOLERANCE = 0.5

/** Re-send the temporary reserve only when the live value is clearly lower. */
export const RESERVE_TOPUP_PERCENT_TOLERANCE = 1

export type ReserveTopUpDecision = 'wait' | 'restore' | 'raise'

/**
 * What the next poll should do. Island mode leaves the reserve untouched.
 * An unknown SoC waits, so a missing reading cannot put the old reserve back early.
 */
export function decideReserveTopUp(input: {
    job: ReserveTopUpJob | null
    socFraction: number | null
    island: boolean
    reserveFraction: number | null
}): ReserveTopUpDecision {
    const job = input.job
    if (!job) {
        return 'wait'
    }
    if (input.island) {
        return 'wait'
    }
    if (input.socFraction === null || !Number.isFinite(input.socFraction)) {
        return 'wait'
    }
    if (input.socFraction * 100 >= job.targetPercent - RESERVE_TOPUP_SOC_TOLERANCE) {
        return 'restore'
    }
    if (input.reserveFraction === null || !Number.isFinite(input.reserveFraction)) {
        return 'raise'
    }
    if (input.reserveFraction * 100 < job.targetPercent - RESERVE_TOPUP_PERCENT_TOLERANCE) {
        return 'raise'
    }
    return 'wait'
}

/**
 * Additional watt-hours on top of the current charge, as a target SoC percent.
 * Rounded up so the plant does not stop short of the requested energy. Capped at 100.
 */
export function targetPercentForAdditionalWh(
    socFraction: number,
    capacityWh: number,
    additionalWh: number,
): number {
    const targetWh = socFraction * capacityWh + additionalWh
    const pct = Math.ceil((targetWh / capacityWh) * 100)
    if (!Number.isFinite(pct)) {
        return 100
    }
    return Math.min(100, Math.max(1, pct))
}
