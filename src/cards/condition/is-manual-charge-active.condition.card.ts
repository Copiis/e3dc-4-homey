
import {RunListener} from '../run-listener';
import {HomePowerStation} from '../../model/home-power-station';

export class IsManualChargeActiveConditionCard implements RunListener {
    run(args: { device: HomePowerStation; [key: string]: unknown }, state: Record<string, unknown>): Promise<unknown> {
        return new Promise<unknown>(async (resolve, reject) => {
            const hps: HomePowerStation = args.device;
            hps.log('Starting card to check if a manual charge is active')
            const state = hps.getManualChargeState()
            resolve(Boolean(state?.active) || hps.hasReserveTopUp())
        })
    }

}

