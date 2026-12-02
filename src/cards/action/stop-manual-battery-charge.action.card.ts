import {RunListener} from '../run-listener';
import {HomePowerStation} from '../../model/home-power-station';
import {formatError} from '../../utils/error-utils';

export class StopManualBatteryChargeActionCard implements RunListener {

    run(args: Record<string, unknown>, _state: Record<string, unknown>): Promise<unknown> {
        return new Promise<unknown>(async (resolve, reject) => {
            const hps: HomePowerStation = args.device as HomePowerStation;
            hps.log('StopManualBatteryChargeActionCard: triggered')
            try {
                const restored = await hps.stopReserveTopUp()
                const state = hps.getManualChargeState()
                if (state && state.active) {
                    const stopped = await hps.getApi().startManualCharge(0, true, hps)
                    if (!stopped) {
                        reject(hps.translate('messages.manual-charge-rejected-by-hps'))
                        return
                    }
                } else if (!restored) {
                    hps.log('StopManualBatteryChargeActionCard: Stop not needed. No charge is running')
                }
                resolve(undefined)
            } catch (reason) {
                hps.log('StopManualBatteryChargeActionCard: failed')
                hps.error(formatError(reason))
                reject(reason)
            }
        })
    }
}
