import type { Device } from '../services/api';

/** Vigencia del PIN de vinculación en el backend (pairing.services.js). */
export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;

/** Estado de cada dispositivo del responsable en el momento de generar el PIN. */
export type DeviceBaseline = Record<string, { status: string; lastPing: string | null }>;

export function snapshotDevices(devices: Device[]): DeviceBaseline {
    const baseline: DeviceBaseline = {};
    for (const d of devices) baseline[d.id] = { status: d.status, lastPing: d.last_ping ?? null };
    return baseline;
}

/**
 * Busca el dispositivo que se vinculó DESPUÉS de generar el PIN.
 *
 * El backend no tiene un endpoint para consultar el estado de un PIN, así que se compara la
 * lista actual con la foto tomada al generarlo. Cuenta como vinculación nueva un dispositivo
 * en estado `linked` que:
 *  - no estaba en la foto (dispositivo nuevo), o
 *  - estaba en otro estado (por ejemplo desvinculado) y ahora está vinculado, o
 *  - ya existía vinculado pero su `last_ping` cambió: el backend solo lo actualiza al
 *    vincular con un PIN, por lo que indica una re-vinculación.
 * Los dispositivos que ya estaban vinculados y no cambiaron se ignoran.
 */
export function findNewlyLinked(baseline: DeviceBaseline, current: Device[]): Device | null {
    const candidates = current.filter(d => {
        if (d.status !== 'linked') return false;
        const before = baseline[d.id];
        if (!before) return true;
        if (before.status !== 'linked') return true;
        return (before.lastPing ?? null) !== (d.last_ping ?? null);
    });
    if (candidates.length === 0) return null;
    // Si hubiera más de uno, el que se vinculó más recientemente
    return candidates.reduce((latest, d) =>
        new Date(d.last_ping ?? 0).getTime() > new Date(latest.last_ping ?? 0).getTime() ? d : latest
    );
}

/**
 * Momento (epoch ms) en que vence el PIN en este equipo.
 * Se usa el vencimiento que informa el backend, salvo que sea incoherente con el reloj local
 * (ya pasado o más lejano que la vigencia): en ese caso se asume la vigencia completa desde
 * ahora. Así un reloj desfasado no oculta el código antes de tiempo ni lo deja para siempre.
 */
export function computeExpiryMs(expiresAtIso: string | null | undefined, nowMs: number): number {
    const fallback = nowMs + PAIRING_CODE_TTL_MS;
    const parsed = expiresAtIso ? new Date(expiresAtIso).getTime() : NaN;
    if (Number.isNaN(parsed)) return fallback;
    const remaining = parsed - nowMs;
    if (remaining <= 0 || remaining > PAIRING_CODE_TTL_MS + 60_000) return fallback;
    return parsed;
}
