import { useSyncExternalStore } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { api, SessionExpiredError, type ProtectionAlert } from './api';

/** Cada cuánto se actualizan las alertas mientras la aplicación está activa. */
export const ALERTS_POLL_MS = 15_000;
/** Alertas recientes que se muestran en el panel. */
const RECENT_LIMIT = 20;
/** Tope de la consulta de no leídas: alcanza para el contador y evita traer todo el historial. */
const UNREAD_LIMIT = 100;
/** Si los datos son más nuevos que esto, un pedido de actualización no vuelve a consultar. */
const MIN_REFRESH_GAP_MS = 5_000;

export type AlertsSnapshot = {
    /** Alertas más recientes (leídas y no leídas), de la más nueva a la más vieja. */
    alerts: ProtectionAlert[];
    unreadCount: number;
    /** true si hay al menos UNREAD_LIMIT no leídas (el contador es un mínimo). */
    unreadCapped: boolean;
    loading: boolean;
    error: string | null;
    lastUpdated: number | null;
};

const INITIAL: AlertsSnapshot = {
    alerts: [],
    unreadCount: 0,
    unreadCapped: false,
    loading: false,
    error: null,
    lastUpdated: null,
};

let snapshot: AlertsSnapshot = INITIAL;
const listeners = new Set<() => void>();

function emit(patch: Partial<AlertsSnapshot>) {
    snapshot = { ...snapshot, ...patch };
    listeners.forEach(listener => listener());
}

// --- estado interno ---------------------------------------------------------------------
let inFlight: Promise<void> | null = null;
let lastFetchAt = 0;
/** Sube con cada cambio local (marcar como leída): una consulta anterior no debe pisarlo. */
let mutation = 0;
/** Sube al cerrar sesión: descarta cualquier consulta que estuviera en curso. */
let epoch = 0;
let sessionExpired = false;

let retainers = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let appStateSub: { remove: () => void } | null = null;

/**
 * Consulta las alertas del responsable en el backend:
 *   GET /events/alerts?limite=20                       → alertas recientes (panel)
 *   GET /events/alerts?soloNoLeidas=true&limite=100    → contador de no leídas
 * El estado de lectura vive en el backend, por eso sobrevive a recargar la página.
 */
export async function refreshAlerts(): Promise<void> {
    if (inFlight) return inFlight;
    const startedEpoch = epoch;
    const startedMutation = mutation;
    let discarded = false;

    inFlight = (async () => {
        emit({ loading: true });
        try {
            const [recent, unread] = await Promise.all([
                api.getAlerts({ limit: RECENT_LIMIT }),
                api.getAlerts({ onlyUnread: true, limit: UNREAD_LIMIT }),
            ]);
            if (startedEpoch !== epoch) return; // se cerró la sesión mientras tanto
            lastFetchAt = Date.now();
            if (startedMutation !== mutation) {
                discarded = true; // el usuario marcó una alerta durante la consulta: datos viejos
                emit({ loading: false });
                return;
            }
            emit({
                alerts: recent,
                unreadCount: unread.length,
                unreadCapped: unread.length >= UNREAD_LIMIT,
                loading: false,
                error: null,
                lastUpdated: Date.now(),
            });
        } catch (e: any) {
            if (startedEpoch !== epoch) return;
            if (e instanceof SessionExpiredError) {
                sessionExpired = true;
                stopTimer();
                emit({ loading: false, error: 'Sesión expirada. Volvé a iniciar sesión.' });
            } else {
                // Se conservan las últimas alertas; el próximo ciclo reintenta
                emit({ loading: false, error: 'No se pudieron actualizar las alertas.' });
            }
        } finally {
            inFlight = null;
        }
    })();

    await inFlight;
    if (discarded) void refreshAlerts();
}

/** Marca una alerta como leída (PATCH /events/alerts/:id/read) con actualización inmediata en pantalla. */
export async function markAlertRead(id: string): Promise<void> {
    const before = snapshot;
    const target = before.alerts.find(a => a.id === id);
    mutation += 1;
    emit({
        alerts: before.alerts.map(a => (a.id === id ? { ...a, read: true } : a)),
        unreadCount: target && !target.read ? Math.max(0, before.unreadCount - 1) : before.unreadCount,
        error: null,
    });
    try {
        await api.markAlertRead(id);
    } catch (e) {
        mutation += 1;
        emit({ alerts: before.alerts, unreadCount: before.unreadCount, error: 'No se pudo marcar la alerta como leída.' });
        throw e;
    }
    void refreshAlerts(); // sincroniza con el backend (por ejemplo, alertas fuera de las recientes)
}

/** Limpia todo: se usa al cerrar sesión para no mostrar alertas de otra cuenta. */
export function resetAlerts(): void {
    epoch += 1;
    mutation += 1;
    inFlight = null;
    lastFetchAt = 0;
    sessionExpired = false;
    stopTimer();
    snapshot = INITIAL;
    listeners.forEach(listener => listener());
}

// --- consulta periódica -----------------------------------------------------------------
function startTimer() {
    if (timer || sessionExpired) return;
    timer = setInterval(() => void refreshAlerts(), ALERTS_POLL_MS);
}

function stopTimer() {
    if (timer) clearInterval(timer);
    timer = null;
}

function onAppStateChange(state: AppStateStatus) {
    if (state === 'active') {
        startTimer();
        void refreshAlerts(); // al volver a la app se actualiza de inmediato
    } else {
        stopTimer(); // en segundo plano no se consulta
    }
}

/**
 * Activa la consulta periódica mientras haya al menos una campanita en pantalla.
 * Devuelve la función que la libera. Así hay una sola consulta para toda la app, aunque se
 * cambie entre Home, Historial y Perfil.
 */
export function retainAlerts(): () => void {
    retainers += 1;
    if (retainers === 1) {
        sessionExpired = false;
        appStateSub = AppState.addEventListener('change', onAppStateChange);
        if (AppState.currentState === 'active' || AppState.currentState == null) {
            startTimer();
            if (Date.now() - lastFetchAt > MIN_REFRESH_GAP_MS) void refreshAlerts();
        }
    } else {
        // Idempotente: reactiva la consulta periódica si se había detenido (p. ej. tras resetAlerts)
        if (AppState.currentState === 'active' || AppState.currentState == null) startTimer();
        if (Date.now() - lastFetchAt > MIN_REFRESH_GAP_MS) void refreshAlerts();
    }

    let released = false;
    return () => {
        if (released) return;
        released = true;
        retainers -= 1;
        if (retainers === 0) {
            stopTimer();
            appStateSub?.remove();
            appStateSub = null;
        }
    };
}

// --- suscripción para React -------------------------------------------------------------
function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

const getSnapshot = () => snapshot;

export function useAlerts(): AlertsSnapshot {
    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
