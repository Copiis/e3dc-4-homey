import {RunListener} from '../run-listener';
import {HomePowerStation} from '../../model/home-power-station';
import {formatError} from '../../utils/error-utils';
import {MIN_MANUAL_CHARGE_WH, resolveAdditionalChargeWh} from '../../utils/additional-charge';
import {targetPercentForAdditionalWh} from '../../utils/reserve-top-up';

export class StartManualBatteryChargeActionPercentageCard implements RunListener {

    run(args: Record<string, unknown>, _state: Record<string, unknown>): Promise<unknown> {
        const hps: HomePowerStation = args.device as HomePowerStation;
        const amount: number = (args.amount as number) ?? 0
        hps.log('StartManualBatteryChargingActionCard: triggered -> ' + amount + '%')
        return hps.beginReserveTopUp(amount).then(result => {
            hps.log('Reserve top-up (target %): ' + result)
        })
    }
}

export class StartManualBatteryChargeWhActionCard implements RunListener {

    run(args: Record<string, unknown>, _state: Record<string, unknown>): Promise<unknown> {
        return new Promise<unknown>((resolve, reject) => {
            const hps: HomePowerStation = args.device as HomePowerStation;
            const amount: number = (args.amount as number) ?? 0
            const unit: string = (args.unit as string) ?? 'wh'
            hps.log('StartManualBatteryChargingActionCardWh: triggered -> ' + amount + ' ' + unit)

            const soc = hps.getCurrentSOC()
            if (soc === null) {
                reject(hps.translate('messages.reserve-topup-soc-unknown'))
                return
            }

            const start = (targetPercent: number) => {
                hps.beginReserveTopUp(targetPercent)
                    .then(result => {
                        hps.log('Reserve top-up (additional): ' + result + ' target ' + targetPercent + '%')
                        resolve(undefined)
                    })
                    .catch(reason => {
                        hps.error(formatError(reason))
                        reject(reason)
                    })
            }

            if (unit === 'percentage') {
                if (!Number.isFinite(amount) || amount < 0 || amount > 100) {
                    reject(hps.translate('messages.invalid-percentage'))
                    return
                }
                hps.getBatteryCapacity()
                    .then(capacity => {
                        const resolved = resolveAdditionalChargeWh(amount, unit, capacity)
                        if ('error' in resolved) {
                            if (resolved.error === 'no-capacity') {
                                reject(hps.translate('messages.manual-charge-capacity-unknown'))
                                return
                            }
                            if (resolved.error === 'too-low') {
                                reject(hps.translate('messages.manual-charge-input-wrong-wh-to-low', {MIN: MIN_MANUAL_CHARGE_WH}))
                                return
                            }
                            reject(hps.translate('messages.invalid-percentage'))
                            return
                        }
                        start(Math.min(100, Math.max(1, Math.ceil(soc * 100 + amount))))
                    })
                    .catch(reason => {
                        hps.error(formatError(reason))
                        reject(reason)
                    })
                return
            }

            const resolved = resolveAdditionalChargeWh(amount, unit, 0)
            if ('error' in resolved) {
                reject(hps.translate('messages.manual-charge-input-wrong-wh-to-low', {MIN: MIN_MANUAL_CHARGE_WH}))
                return
            }
            hps.getBatteryCapacity()
                .then(capacity => {
                    if (!Number.isFinite(capacity) || capacity <= 0) {
                        reject(hps.translate('messages.manual-charge-capacity-unknown'))
                        return
                    }
                    start(targetPercentForAdditionalWh(soc, capacity, resolved.wh))
                })
                .catch(reason => {
                    hps.log('Unable to start reserve top-up. Error reading battery capacity')
                    hps.error(formatError(reason))
                    reject(reason)
                })
        })
    }
}
