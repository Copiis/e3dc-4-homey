import { PowerModeState } from '../model/home-power-station';
import { RscpApi } from '../rscp-api';
import { formatError } from '../utils/error-utils';
import { IHpsDevice } from '../types/hps-device';
import { FLOW_GRID_CHARGE_OWNER } from '../utils/reserve-top-up';


const POWER_MODE_AUTO = 0;
const POWER_MODE_GRID_CHARGE = 4;

/**
 * Keep-alive interval for active EMS power modes.
 * Must be short (~10s) so that E3DC keeps IDLE, CHARGE and DISCHARGE active.
 * GRID_CHARGE uses the Notstromreserve and is not sent again. The timer still
 * watches the duration and the SOC target.
 * The main live data poll (SYNC_INTERVAL) is intentionally longer (30s) to reduce read load.
 */
const POWER_MODE_REFRESH_MS = 10 * 1000;

/**
 * PowerModeManager
 *
 * Verwaltet den aktuellen Power-Mode-Zustand des HKW (AUTO, IDLE, CHARGE, DISCHARGE, GRID_CHARGE).
 *
 * Zuständigkeiten:
 * - Speichern und Abfragen des aktuellen PowerModeState
 * - Scheduling von Refresh-Timern (alle 10s) für manuelle oder geplante Modi (EMS keep-alive)
 * - Revertieren zu AUTO bei Ablauf oder Erreichen von Bedingungen (untilSoc/Expiry)
 * - Expire-Timer für reine Power-Mode-Pläne werden vom EmsScheduleExecutor verwaltet
 *
 * Wird eng mit EmsScheduleManager und dem HKW-Device zusammen verwendet.
 * Alle Befehle an die RSCP-API werden über die apiFactory delegiert.
 */
export class PowerModeManager {
  private powerModeState: PowerModeState | null = null;
  private powerModeLoopId: NodeJS.Timeout | null = null;
  private consecutiveFailures = 0;
  private onStateCleared?: () => void;
  private onUntilSocFinished?: (scheduleId?: string) => void;

  constructor(
    private readonly device: IHpsDevice,
    private readonly apiFactory: () => RscpApi,
    private readonly logger: { log: (msg: string) => void; error: (msg: string) => void },
  ) {}

  /**
   * EmsScheduleManager registers these after the executor exists.
   * onStateCleared drops a pending false-retry. onUntilSocFinished removes the plan.
   */
  setLifecycleHooks(hooks: {
    onStateCleared?: () => void;
    onUntilSocFinished?: (scheduleId?: string) => void;
  }): void {
    this.onStateCleared = hooks.onStateCleared;
    this.onUntilSocFinished = hooks.onUntilSocFinished;
  }

  /**
   * Setzt den aktuellen Power-Mode-State.
   * Startet bei Bedarf den Refresh-Timer und den Expire-Timer.
   *
   * @param state - Neuer State oder null zum Deaktivieren
   */
  setPowerModeState(state: PowerModeState | null): void {
    this.powerModeState = state;
    this.consecutiveFailures = 0; // reset on new command / state change
    if (this.powerModeLoopId) {
      clearTimeout(this.powerModeLoopId);
      this.powerModeLoopId = null;
    }
    if (state !== null) {
      this.schedulePowerModeRefresh();
      // Expire timer scheduling for schedule-based plans is handled by EmsScheduleExecutor
    } else {
      this.onStateCleared?.();
    }
  }

  /**
   * Gibt den aktuell aktiven Power-Mode-State zurück (oder null).
   */
  getPowerModeState(): PowerModeState | null {
    return this.powerModeState;
  }

  private schedulePowerModeRefresh() {
    this.powerModeLoopId = this.device.homey.setTimeout(() => this.refreshPowerMode(), POWER_MODE_REFRESH_MS);
  }

  private refreshPowerMode() {
    this.powerModeLoopId = null;
    const state = this.powerModeState;
    if (!state) {
      return;
    }

    if (state.untilSoc) {
      const socFraction = this.device.getCurrentSOC();
      const socKnown = typeof socFraction === 'number' && Number.isFinite(socFraction);
      const currentSoc = socKnown ? socFraction * 100 : null;
      const expired = typeof state.expiresAt === 'number' && Date.now() >= state.expiresAt;
      if (socKnown && currentSoc !== null && currentSoc >= state.untilSoc) {
        this.logger.log(`[Ladeplan] untilSoc ${state.untilSoc}% reached (current ${currentSoc}%), reverting to AUTO (scheduleId=${state.scheduleId || 'none'})`);
        this.finishUntilSoc(state);
        return;
      }
      if (expired) {
        const socText = socKnown ? `${currentSoc}%` : 'unbekannt';
        this.logger.log(`[Ladeplan] untilSoc ${state.untilSoc}% not reached (current ${socText}), expiresAt abgelaufen, reverting to AUTO (scheduleId=${state.scheduleId || 'none'})`);
        this.finishUntilSoc(state);
        return;
      }
    } else if (state.expiresAt && Date.now() >= state.expiresAt) {
      this.revertPowerMode(state.scheduleId);
      return;
    }
    if (state.mode === POWER_MODE_GRID_CHARGE) {
      this.schedulePowerModeRefresh();
      return;
    }
    this.logger.log(`[Ladeplan] refreshPowerMode: sending mode=${state.mode} power=${state.powerW} (scheduleId=${state.scheduleId || 'none'})`);

    const planScheduleId = state.scheduleId;
    const planMode = state.mode;
    const planPowerW = state.powerW;
    const stillRunning = () => {
      const current = this.powerModeState;
      return !!current
        && current.scheduleId === planScheduleId
        && current.mode === planMode
        && current.powerW === planPowerW;
    };

    const sendAndScheduleNext = () => {
      this.apiFactory()
        .setPowerMode(state.mode, state.powerW, true, this.device)
        .then((result: unknown) => {
          if (!stillRunning()) {
            return;
          }
          if (result === false) {
            this.consecutiveFailures++;
            this.logger.log(`[Ladeplan] refreshPowerMode result for ${state.scheduleId || 'unknown'}: false (failures=${this.consecutiveFailures})`);
            this.device.recordAnalysisEvent('warn', `Power Mode abgelehnt durch HKW (möglicherweise AI360-Modus, Entladesperre oder interne Optimierung aktiv). Mode=${state.mode} schedule=${state.scheduleId || 'unknown'}`);

            // Throttle on repeated failures (point 2)
            if (this.consecutiveFailures >= 3) {
              this.logger.log(`[Ladeplan] Too many consecutive Power Mode rejections (${this.consecutiveFailures}), pausing refresh for 60s`);
              if (!stillRunning()) {
                return;
              }
              this.powerModeLoopId = this.device.homey.setTimeout(() => this.refreshPowerMode(), 60 * 1000);
              return;
            }
          } else {
            this.consecutiveFailures = 0;
          }
          if (stillRunning()) {
            this.schedulePowerModeRefresh();
          }
        })
        .catch((e: unknown) => {
          this.consecutiveFailures++;
          this.logger.error('[Ladeplan] Power mode refresh failed: ' + formatError(e));
          if (stillRunning()) {
            this.schedulePowerModeRefresh();
          }
        });
    };

    sendAndScheduleNext();
  }

  private finishUntilSoc(state: PowerModeState): void {
    this.releaseGridReserve(state);
    this.clearLoop();
    this.powerModeState = null;
    this.onStateCleared?.();
    this.onUntilSocFinished?.(state.scheduleId);
    this.apiFactory().setPowerMode(POWER_MODE_AUTO, 0, true, this.device)
      .catch((e: unknown) => this.logger.error('[Ladeplan] untilSoc revert failed: ' + formatError(e)));
  }

  private clearLoop(): void {
    if (this.powerModeLoopId) {
      clearTimeout(this.powerModeLoopId);
      this.powerModeLoopId = null;
    }
  }

  /**
   * Revert to AUTO mode. Called on expiry or manual deletion.
   * Schedule removal (if any) is the caller's responsibility (usually EmsScheduleStore).
   */
  revertPowerMode(scheduleId?: string) {
    this.releaseGridReserve(this.powerModeState);
    this.logger.log(`[Ladeplan] Power mode EXPIRED, reverting to AUTO (scheduleId=${scheduleId || 'none'})`);
    this.device.recordAnalysisEvent('info', `[Ladeplan] Power mode expired for ${scheduleId || 'unknown'}`);
    if (scheduleId) {
      // caller (EMS) should clear its expire timer + remove schedule
    }
    this.clearLoop();
    this.powerModeState = null;
    this.onStateCleared?.();
    this.apiFactory().setPowerMode(POWER_MODE_AUTO, 0, true, this.device)
      .catch((e: unknown) => this.logger.error('[Ladeplan] auto revert failed: ' + formatError(e)));
  }

  /** Puts back only the reserve this grid-charge owns. */
  private releaseGridReserve(state: PowerModeState | null): void {
    if (!state || state.mode !== POWER_MODE_GRID_CHARGE) {
      return;
    }
    const stop = this.device.stopReserveTopUp;
    if (!stop) {
      return;
    }
    const owner = state.scheduleId || FLOW_GRID_CHARGE_OWNER;
    stop.call(this.device, owner).catch((e: unknown) => {
      this.logger.error('[Ladeplan] Notstromreserve zurücksetzen fehlgeschlagen: ' + formatError(e));
    });
  }

  stop() {
    this.clearLoop();
  }
}
