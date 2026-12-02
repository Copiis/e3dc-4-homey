import { EmergencyPowerState } from 'easy-rscp';
import { Logger } from '../internal-api/logger';
import {
    decideReserveTopUp,
    reserveStopApplies,
    ReserveTopUpJob,
} from '../utils/reserve-top-up';

export const RESERVE_TOPUP_STORE_KEY = 'reserveTopUp'

export interface ReserveTopUpHost {
    log(...args: unknown[]): void
    error(...args: unknown[]): void
    translate(key: string, tags?: Record<string, string>): string
    getStoreValue(key: string): unknown
    setStoreValue(key: string, value: unknown): Promise<unknown>
    unsetStoreValue(key: string): Promise<unknown>
    getCurrentSOC(): number | null
    getEmergencyPowerState(): EmergencyPowerState | null
    getApi(): {
        writeEmergencyPowerReserve(
            amount: number,
            asPercentage: boolean,
            allowReconnect: boolean,
            log: Logger,
        ): Promise<unknown>
    }
    recordAnalysisEvent(level: 'info' | 'warn' | 'error', message: string): void
    postTimelineNotification(excerpt: string): void
    manualBatteryChargingStartedTrigger?: { trigger(value: number | undefined): void }
    manualBatteryChargingStoppedTrigger?: { trigger(value: number | undefined): void }
}

/**
 * Fills the house battery by raising the Notstromreserve, then writes the previous
 * reserve back. The native manual-charge command is not used.
 */
export class ReserveTopUpManager {
    private tail: Promise<void> = Promise.resolve()

    constructor(private readonly device: ReserveTopUpHost) {}

    job(): ReserveTopUpJob | null {
        const raw = this.device.getStoreValue(RESERVE_TOPUP_STORE_KEY)
        if (!raw || typeof raw !== 'object') {
            return null
        }
        const targetPercent = Number((raw as { targetPercent?: unknown }).targetPercent)
        const restoreWh = Number((raw as { restoreWh?: unknown }).restoreWh)
        if (!Number.isFinite(targetPercent) || targetPercent < 1 || targetPercent > 100) {
            return null
        }
        if (!Number.isFinite(restoreWh) || restoreWh < 0) {
            return null
        }
        const ownerRaw = (raw as { owner?: unknown }).owner
        const owner = typeof ownerRaw === 'string' && ownerRaw.length > 0 ? ownerRaw : undefined
        return owner ? { targetPercent, restoreWh, owner } : { targetPercent, restoreWh }
    }

    hasJob(): boolean {
        return this.job() !== null
    }

    begin(targetPercent: number, owner?: string): Promise<'started' | 'already'> {
        return this.enqueue(() => this.beginLocked(targetPercent, owner))
    }

    stop(owner?: string): Promise<boolean> {
        return this.enqueue(() => this.stopLocked(owner))
    }

    tick(): Promise<void> {
        return this.enqueue(() => this.tickLocked())
    }

    private enqueue<T>(fn: () => Promise<T>): Promise<T> {
        const run = this.tail.then(fn, fn)
        this.tail = run.then(() => undefined, () => undefined)
        return run
    }

    private async beginLocked(targetPercent: number, owner?: string): Promise<'started' | 'already'> {
        if (!Number.isFinite(targetPercent) || targetPercent < 1 || targetPercent > 100) {
            throw new Error(this.device.translate('messages.invalid-percentage'))
        }
        const eps = this.device.getEmergencyPowerState()
        if (eps?.island) {
            throw new Error(this.device.translate('messages.reserve-topup-island'))
        }
        const soc = this.device.getCurrentSOC()
        if (soc === null) {
            throw new Error(this.device.translate('messages.reserve-topup-soc-unknown'))
        }
        const existing = this.job()
        if (soc * 100 >= targetPercent - 0.5) {
            if (existing && reserveStopApplies(existing, owner)) {
                await this.restoreLocked(existing, 'done')
            }
            this.device.log('Reserve top-up skipped. Battery is already at ' + targetPercent + '%')
            return 'already'
        }
        if (!eps || !Number.isFinite(eps.reserveWh)) {
            throw new Error(this.device.translate('messages.reserve-topup-unknown'))
        }
        const restoreWh = existing?.restoreWh ?? eps.reserveWh
        if (existing && existing.targetPercent === targetPercent && existing.owner === owner) {
            return 'started'
        }
        await this.device.getApi().writeEmergencyPowerReserve(targetPercent, true, true, this.device)
        const stored: ReserveTopUpJob = owner
            ? { targetPercent, restoreWh, owner }
            : { targetPercent, restoreWh }
        try {
            await this.device.setStoreValue(RESERVE_TOPUP_STORE_KEY, stored)
        } catch (storeError) {
            if (!existing) {
                await this.device.getApi().writeEmergencyPowerReserve(restoreWh, false, true, this.device).catch(() => undefined)
            }
            throw storeError
        }
        const restoreText = String(Math.round(restoreWh))
        this.device.recordAnalysisEvent(
            'info',
            `Hausakku über Notstromreserve bis ${targetPercent}%, danach ${restoreText} Wh`,
        )
        this.device.postTimelineNotification(this.device.translate('timeline.reserve-topup-started', {
            TARGET: String(targetPercent),
            RESTORE: restoreText,
        }))
        if (!existing) {
            this.device.manualBatteryChargingStartedTrigger?.trigger(undefined)
        }
        this.device.log('Reserve top-up started until ' + targetPercent + '%, restore ' + restoreText + ' Wh')
        return 'started'
    }

    private async stopLocked(owner?: string): Promise<boolean> {
        const job = this.job()
        if (!reserveStopApplies(job, owner)) {
            return false
        }
        await this.restoreLocked(job as ReserveTopUpJob, 'stopped')
        return true
    }

    private async tickLocked(): Promise<void> {
        const job = this.job()
        const eps = this.device.getEmergencyPowerState()
        const decision = decideReserveTopUp({
            job,
            socFraction: this.device.getCurrentSOC(),
            island: Boolean(eps?.island),
            reserveFraction: fractionOrNull(eps?.reservePercentage),
        })
        if (!job || decision === 'wait') {
            return
        }
        if (decision === 'restore') {
            await this.restoreLocked(job, 'done')
            return
        }
        await this.device.getApi().writeEmergencyPowerReserve(job.targetPercent, true, true, this.device)
        this.device.log('Reserve top-up re-applied at ' + job.targetPercent + '%')
    }

    private async restoreLocked(job: ReserveTopUpJob, why: 'done' | 'stopped'): Promise<void> {
        await this.device.getApi().writeEmergencyPowerReserve(job.restoreWh, false, true, this.device)
        await this.device.unsetStoreValue(RESERVE_TOPUP_STORE_KEY)
        const restoreText = String(Math.round(job.restoreWh))
        const key = why === 'done' ? 'timeline.reserve-topup-done' : 'timeline.reserve-topup-stopped'
        this.device.postTimelineNotification(this.device.translate(key, {
            TARGET: String(job.targetPercent),
            RESTORE: restoreText,
        }))
        this.device.recordAnalysisEvent(
            'info',
            why === 'done'
                ? `Hausakku ${job.targetPercent}% erreicht, Notstromreserve zurück auf ${restoreText} Wh`
                : `Laden über Notstromreserve abgebrochen, Reserve zurück auf ${restoreText} Wh`,
        )
        this.device.manualBatteryChargingStoppedTrigger?.trigger(undefined)
        this.device.log('Reserve top-up ' + why + ', reserve restored to ' + restoreText + ' Wh')
    }
}

function fractionOrNull(value: number | undefined): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return null
    }
    return value
}
