import { describe, it } from 'node:test'
import assert from 'node:assert'
import { decideReserveTopUp, reserveStopApplies, targetPercentForAdditionalWh } from '../src/utils/reserve-top-up'

const job = { targetPercent: 80, restoreWh: 4748 }

describe('decideReserveTopUp', () => {
    it('waits when no job is stored', () => {
        assert.strictEqual(decideReserveTopUp({
            job: null,
            socFraction: 0.2,
            island: false,
            reserveFraction: 0.5,
        }), 'wait')
    })

    it('does not touch the reserve while the plant is in island mode', () => {
        assert.strictEqual(decideReserveTopUp({
            job,
            socFraction: 0.9,
            island: true,
            reserveFraction: 0.8,
        }), 'wait')
    })

    it('waits when the battery reading is missing', () => {
        assert.strictEqual(decideReserveTopUp({
            job,
            socFraction: null,
            island: false,
            reserveFraction: 0.8,
        }), 'wait')
    })

    it('restores once the battery has reached the target', () => {
        assert.strictEqual(decideReserveTopUp({
            job,
            socFraction: 0.796,
            island: false,
            reserveFraction: 0.8,
        }), 'restore')
    })

    it('raises the reserve again when it is still the old value', () => {
        assert.strictEqual(decideReserveTopUp({
            job,
            socFraction: 0.4,
            island: false,
            reserveFraction: 0.5,
        }), 'raise')
    })

    it('waits while the temporary reserve is already in place', () => {
        assert.strictEqual(decideReserveTopUp({
            job,
            socFraction: 0.6,
            island: false,
            reserveFraction: 0.8,
        }), 'wait')
    })
})

describe('reserveStopApplies', () => {
    it('lets a plan stop only its own charge', () => {
        const plan = { targetPercent: 95, restoreWh: 4748, owner: 'plan-1' }
        const card = { targetPercent: 80, restoreWh: 4748 }
        assert.strictEqual(reserveStopApplies(plan, 'plan-1'), true)
        assert.strictEqual(reserveStopApplies(plan, 'plan-2'), false)
        assert.strictEqual(reserveStopApplies(card, 'plan-1'), false)
        assert.strictEqual(reserveStopApplies(plan, undefined), true)
    })
})

describe('targetPercentForAdditionalWh', () => {
    it('rounds the extra energy up and caps at 100', () => {
        assert.strictEqual(targetPercentForAdditionalWh(0.2, 9510, 2000), 42)
        assert.strictEqual(targetPercentForAdditionalWh(0.9, 9510, 5000), 100)
    })
})
