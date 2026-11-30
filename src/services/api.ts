import { tokenStorage } from './tokenStorage';
import { deviceSession } from './deviceSession';
import { getOrCreateDeviceUuid } from './deviceIdentity';
import { ACTION_ID, defaultAction, parseAction, type RuleAction, type RuleType } from '../utils/rules';

// Asegurate de tener EXPO_PUBLIC_API_URL en tu archivo .env
const API_URL = (process.env.EXPO_PUBLIC_API_URL || 'http://10.10.0.181:3000').replace(/\/$/, '');
const API_KEY = process.env.EXPO_PUBLIC_API_KEY || '';

export type CustomRule = {
    id: string;
    value: string;
    rule_type: RuleType;
    /** Acción de la regla (block, alert o log_only). */
    action: RuleAction;
    created_at?: string;
};

/** Error HTTP del backend; conserva el código para distinguir validaciones (400) de otros errores. */
export class ApiError extends Error {
    constructor(message: string, public readonly status: number) {
        super(message);
        this.name = 'ApiError';
    }
}

/**
 * El backend rechaza (HTTP 400) una regla personalizada que ya existe en la lista oficial:
 * "Esa regla ya existe en la lista general del sistema".
 */
export function isSystemDuplicateError(e: unknown): boolean {
    return e instanceof ApiError && e.status === 400 && /lista general/i.test(e.message);
}

export type DeviceStatus = 'linked' | 'pending' | 'unlinked';

/** Dispositivo tal como lo devuelve GET /devices (campos del backend). */
export type Device = {
    id: string;
    device_uuid: string;
    alias_name: string;
    os_model?: string | null;
    status: DeviceStatus;
    protection_status: boolean;
    last_ping?: string | null;
    creation_time?: string;
};

/**
 * Evento tal como lo devuelve GET /events. `action` es la clasificación del backend:
 * la acción de la regla que coincidió (block, alert, log_only) o null si no coincidió ninguna.
 */
export type ProtectionEvent = {
    id: string;
    id_device: string;
    alias_name: string;
    os_model?: string | null;
    event_type: string;
    value: string;
    category: string | null;
    action: RuleAction | null;
    event_time: string;
    es_critico: boolean;
};

export type AlertSeverity = 'critical' | 'warning' | 'info';

/** Alerta tal como la devuelve GET /events/alerts. */
export type ProtectionAlert = {
    id: string;
    id_event: string;
    event_type: string;
    value: string;
    device_name: string;
    severity: AlertSeverity;
    message: string;
    read: boolean;
    alert_time: string;
};

/** Respuesta de POST /events (campo `event`). `alert_generated` indica si se creó una alerta. */
export type ReportedEvent = {
    id: string;
    event_type: string;
    value: string;
    category: string | null;
    action: RuleAction | null;
    event_time: string;
    alert_generated: boolean;
};

export type SyncStatus = 'UP_TO_DATE' | 'RESET';

/**
 * Regla tal como llega en la sincronización: `{ value, action }`.
 * El backend anterior enviaba solo el valor (string); se acepta para no romper durante el despliegue.
 */
export type SyncedRule = { value: string; action?: string } | string;

/** Respuesta de GET /sync/system (versión + checksum para saber si hay que actualizar). */
export type SystemSyncResponse = {
    status: SyncStatus;
    current_version: number;
    checksum: string;
    data?: {
        total: number;
        domain: SyncedRule[];
        keyword: SyncedRule[];
        regex: SyncedRule[];
        syncedAt: string;
    };
};

/** Contenido de `data` en GET /sync/custom/device (timestamp + checksum). */
export type DeviceSyncResponse = {
    status: SyncStatus;
    current_timestamp: number;
    checksum: string;
    data?: {
        total: number;
        domain: SyncedRule[];
        keyword: SyncedRule[];
        syncedAt: string;
    };
};

/**
 * Resultado de consultar las reglas del dispositivo protegido.
 *  - ok:      el backend respondió con reglas (el dispositivo sigue vinculado).
 *  - state:   el backend CONFIRMÓ que está en desvinculación pendiente o desvinculado.
 *  - offline: no hubo conexión con el servidor.
 *  - error:   el servidor respondió, pero eso no confirma ni niega el vínculo
 *             (error 5xx, API key rechazada, petición inválida, etc.).
 */
export type DeviceSyncResult =
    | { kind: 'ok'; response: DeviceSyncResponse }
    | { kind: 'state'; state: 'pending' | 'unlinked' }
    | { kind: 'offline' }
    | { kind: 'error'; status: number; message: string };

/** Estado del vínculo del dispositivo protegido, confirmado por el backend. */
export type DeviceLinkState = 'linked' | 'pending' | 'unlinked';

type RawCustomRule = {
    id: string;
    value: string;
    rule_type: RuleType;
    action?: string;
    action_id?: number | string;
    creation_time?: string;
    created_at?: string;
};

function toCustomRule(r: RawCustomRule, type: RuleType = r.rule_type): CustomRule {
    return {
        id: r.id,
        value: r.value,
        rule_type: type,
        action: parseAction(r.action, r.action_id) ?? defaultAction(type),
        created_at: r.creation_time ?? r.created_at,
    };
}

type LoginResponse = {
    JWT: string;
    refresh_token: string;
    user: { id: string; email: string, name?: string | null };
};

function extractRules(payload: any): CustomRule[] {
    const data = payload?.data ?? payload;
    if (!data) return [];

    // Caso A: array directo
    if (Array.isArray(data)) {
        return data.map((r: RawCustomRule) => toCustomRule(r));
    }

    // Caso B: { total, domain: [], keyword: [], updatedAt }
    const rules: CustomRule[] = [];
    if (Array.isArray(data.domain)) {
        data.domain.forEach((r: RawCustomRule) => rules.push(toCustomRule(r, 'domain')));
    }
    if (Array.isArray(data.keyword)) {
        data.keyword.forEach((r: RawCustomRule) => rules.push(toCustomRule(r, 'keyword')));
    }
    return rules;
}

async function persistTokens(data: LoginResponse) {
    await tokenStorage.setAccessToken(data.JWT);
    await tokenStorage.setRefreshToken(data.refresh_token);
    if (data.user) await tokenStorage.setUser(data.user);
}

// --- Refresh automático de JWT ---
/** El backend rechazó la sesión del responsable y no se pudo renovar: hay que volver a iniciar sesión. */
export class SessionExpiredError extends Error {
    constructor(message = 'Sesión expirada. Volvé a iniciar sesión.') {
        super(message);
        this.name = 'SessionExpiredError';
    }
}

/**
 *  - ok:          se renovó el JWT.
 *  - rejected:    el backend rechazó el refresh token (sesión inválida): se cerró la sesión local.
 *  - unavailable: no se pudo renovar por un problema temporal (red, 5xx, API key mal cargada).
 *                 NO se cierra la sesión: el usuario puede reintentar.
 */
type RefreshResult = 'ok' | 'rejected' | 'unavailable';

let refreshPromise: Promise<RefreshResult> | null = null;

async function tryRefresh(): Promise<RefreshResult> {
    if (refreshPromise) return refreshPromise;

    refreshPromise = (async (): Promise<RefreshResult> => {
        try {
            const rt = await tokenStorage.getRefreshToken();
            if (!rt) return 'rejected';

            let res: Response;
            try {
                res = await fetch(`${API_URL}/auth/refresh`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'x-api-key': API_KEY },
                    body: JSON.stringify({ refresh_token: rt }),
                });
            } catch {
                return 'unavailable'; // sin conexión
            }

            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                // El controlador de auth rechaza con { error } (400/401): sesión inválida o vencida.
                // Un 401 de la API key viene como { message } y un 5xx es temporal: no cierran la sesión.
                if ([400, 401, 403].includes(res.status) && typeof body?.error === 'string') {
                    await tokenStorage.clearAll();
                    return 'rejected';
                }
                return 'unavailable';
            }

            const data = await res.json().catch(() => null);
            const newAccess = data?.JWT ?? data?.access_token;
            if (!newAccess) return 'unavailable';

            await tokenStorage.setAccessToken(newAccess);
            if (data.refresh_token) await tokenStorage.setRefreshToken(data.refresh_token);
            if (data.user) await tokenStorage.setUser(data.user);
            return 'ok';
        } catch (e) {
            console.warn('[tryRefresh] Error:', e);
            return 'unavailable';
        } finally {
            refreshPromise = null;
        }
    })();

    return refreshPromise;
}

/**
 * El backend responde 401 cuando el JWT del responsable es inválido o expiró.
 * Por compatibilidad con despliegues anteriores, que respondían 403 con el mensaje
 * "Token inválido o expirado", ese caso puntual también se trata como sesión expirada.
 */
async function isSessionExpired(response: Response): Promise<boolean> {
    if (response.status === 401) {
        // El JWT rechazado responde { error }. La API key rechazada también es 401, pero con
        // { success: false, message }: es un problema de configuración, no una sesión vencida.
        const body = await response.clone().json().catch(() => ({}));
        return typeof body?.error === 'string';
    }
    if (response.status !== 403) return false;
    const body = await response.clone().json().catch(() => ({}));
    return typeof body?.error === 'string' && /token.*(inv[aá]lido|expirado)/i.test(body.error);
}

async function fetchWithAuth(endpoint: string, options: RequestInit = {}, _retry = false) {
    const token = await tokenStorage.getAccessToken();

    const headers = {
        'Content-Type': 'application/json',
        'x-api-key': API_KEY,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers,
    };

    const response = await fetch(`${API_URL}${endpoint}`, {
        ...options,
        headers,
    });

    // Solo una sesión expirada dispara el refresh. Un 403 es "autenticado pero sin permiso"
    // y debe mostrarse como error normal, no cerrar la sesión.
    if (await isSessionExpired(response)) {
        if (_retry) throw new SessionExpiredError();
        const refreshed = await tryRefresh();
        if (refreshed === 'ok') return fetchWithAuth(endpoint, options, true);   // ← solo 1 reintento
        if (refreshed === 'rejected') throw new SessionExpiredError();
        throw new Error('No se pudo renovar la sesión porque el servidor no respondió. Intentá de nuevo en unos instantes.');
    }

    if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new ApiError(errorData.error || errorData.message || 'Error en la petición', response.status);
    }

    if (response.status === 204) return null;

    return response.json();
}

export const api = {
    // --- LISTA NEGRA / REGLAS PERSONALIZADAS ---
    getCustomRules: async (): Promise<CustomRule[]> => {
        const res = await fetchWithAuth('/sync/custom/user');
        return extractRules(res);
    },

    /** Crea (o reactiva) una regla. Envía `action_id` para que el backend guarde la acción elegida. */
    addCustomRule: async (value: string, ruleType: RuleType, action: RuleAction): Promise<CustomRule> => {
        const res = await fetchWithAuth('/sync/custom/user', {
            method: 'POST',
            body: JSON.stringify({ value, rule_type: ruleType, action_id: ACTION_ID[action] }),
        });
        // La respuesta del alta no incluye el id: la pantalla vuelve a leer la lista
        const rule = res?.data ?? res;
        return toCustomRule(rule, rule?.rule_type ?? ruleType);
    },

    updateCustomRule: async (
        ruleId: string,
        value: string,
        ruleType: RuleType,
        action: RuleAction
    ): Promise<CustomRule> => {
        const res = await fetchWithAuth(`/sync/custom/user/${ruleId}`, {
            method: 'PUT',
            body: JSON.stringify({ value, rule_type: ruleType, action_id: ACTION_ID[action] }),
        });
        const rule = res?.data ?? res;
        return toCustomRule(rule, rule?.rule_type ?? ruleType);
    },

    deleteCustomRule: async (ruleId: string): Promise<void> => {
        await fetchWithAuth(`/sync/custom/user/${ruleId}`, {
            method: 'DELETE',
        });
    },

    // --- DISPOSITIVOS ---
    getDevices: async (): Promise<Device[]> => {
        // El backend responde { devices: [...] }
        const res = await fetchWithAuth('/devices');
        return Array.isArray(res?.devices) ? res.devices : [];
    },

    /**
     * Estado de la sesión guardada del responsable (se usa al abrir la app o recargar la página).
     *  - none:       no hay sesión, o el backend la rechazó (ya se limpió): ir al inicio.
     *  - valid:      hay sesión y el backend la aceptó (renovando el JWT si hizo falta).
     *  - unverified: hay sesión guardada pero no se pudo verificar (sin conexión o servidor caído):
     *                se conserva y se entra igual, sin cerrar la sesión por un problema temporal.
     */
    restoreSession: async (): Promise<'none' | 'valid' | 'unverified'> => {
        const [access, refresh] = await Promise.all([
            tokenStorage.getAccessToken(),
            tokenStorage.getRefreshToken(),
        ]);
        if (!access && !refresh) return 'none';
        try {
            await fetchWithAuth('/devices'); // consulta liviana: renueva el JWT si venció
            return 'valid';
        } catch (e) {
            if (e instanceof SessionExpiredError) {
                await tokenStorage.clearAll();
                return 'none';
            }
            return 'unverified';
        }
    },

    // --- EVENTOS Y ALERTAS (responsable) ---
    getEvents: async (deviceId?: string): Promise<ProtectionEvent[]> => {
        const qs = deviceId ? `?deviceId=${encodeURIComponent(deviceId)}` : '';
        const res = await fetchWithAuth(`/events${qs}`);
        return Array.isArray(res?.events) ? res.events : [];
    },

    getAlerts: async (opts: { onlyUnread?: boolean; limit?: number } = {}): Promise<ProtectionAlert[]> => {
        const params = new URLSearchParams();
        if (opts.onlyUnread) params.set('soloNoLeidas', 'true');
        if (opts.limit) params.set('limite', String(opts.limit));
        const qs = params.toString() ? `?${params.toString()}` : '';
        const res = await fetchWithAuth(`/events/alerts${qs}`);
        return Array.isArray(res?.alerts) ? res.alerts : [];
    },

    markAlertRead: async (alertId: string): Promise<void> => {
        await fetchWithAuth(`/events/alerts/${alertId}/read`, { method: 'PATCH' });
    },

    // El responsable solicita la desvinculación: el dispositivo pasa a 'pending'
    requestUnlink: async (deviceId: string): Promise<void> => {
        await fetchWithAuth(`/devices/${deviceId}/unlink`, { method: 'POST' });
    },

    // --- REGISTRO + LOGIN AUTOMÁTICO ---
    register: async (
        name: string,
        surname: string,
        email: string,
        password: string
    ) => {
        const registerRes = await fetch(`${API_URL}/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 
                'x-api-key': API_KEY, },
            body: JSON.stringify({ name, surname, email, password }),
        });

        if (!registerRes.ok) {
            const errorData = await registerRes.json().catch(() => ({}));
            // Asegúrate de atrapar las distintas formas en que el back envía el error
            const message = errorData.message || errorData.error || errorData.mensaje || 'Error al registrar usuario';
            throw new Error(message); 
        }

        const loginRes = await fetch(`${API_URL}/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-api-key': API_KEY, },
            body: JSON.stringify({ email, password }),
        });

        if (!loginRes.ok) {
            // ⬇️ NUEVO: capturar status y body reales
            const errorBody = await loginRes.json().catch(() => ({}));
            console.warn('[register] login automático falló', {
                status: loginRes.status,
                body: errorBody,
                email,
            });
            throw new Error(
                `Usuario creado, pero no se pudo iniciar sesión (${loginRes.status}: ${errorBody.error ?? errorBody.message ?? 'sin detalle'}). Probá iniciar sesión manualmente.`
            );
        }

        if (!loginRes.ok) {
            throw new Error(
                'Usuario creado, pero no se pudo iniciar sesión. Probá iniciar sesión manualmente.'
            );
        }

        const loginData: LoginResponse = await loginRes.json();
        await persistTokens(loginData);
        return loginData;
    },

    // --- LOGIN ---
    login: async (email: string, password: string): Promise<LoginResponse> => {
        const res = await fetch(`${API_URL}/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-api-key': API_KEY,},
            body: JSON.stringify({ email, password }),
        });

        if (!res.ok) {
            const errorData = await res.json().catch(() => ({}));
            throw new Error(
                errorData.message || errorData.error || 'Credenciales incorrectas'
            );
        }

        const data: LoginResponse = await res.json();
        await persistTokens(data);
        return data;
    },

    // --- LOGOUT ---
    logout: async () => {
        await tokenStorage.clearAll();
    },

};

async function readError(res: Response, fallback: string): Promise<string> {
    const body = await res.json().catch(() => ({}));
    return body.error || body.message || fallback;
}

export const pairingApi = {
    // 1. El responsable genera el código
    generatePairingCode: async (): Promise<{ code: string; expiresAt: string }> => {
        const token = await tokenStorage.getAccessToken();
        const res = await fetch(`${API_URL}/pairing/generate`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': API_KEY,
                Authorization: `Bearer ${token}`,
            },
        });
        if (!res.ok) throw new Error(await readError(res, 'Error al generar el código'));
        return res.json();
    },

    // 2. El protegido ingresa el código. Usa siempre el UUID persistente.
    consumePairingCode: async (code: string, alias: string) => {
        const deviceUuid = await getOrCreateDeviceUuid();
        const res = await fetch(`${API_URL}/pairing/consume`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-api-key': API_KEY },
            body: JSON.stringify({
                code,
                device_uuid: deviceUuid,
                alias_name: alias,
                os_model: 'Web Browser',
            }),
        });

        if (!res.ok) throw new Error(await readError(res, 'PIN inválido o expirado'));

        const data = await res.json();
        await deviceSession.setToken(data.device_token);
        return data;
    },
};

// Lista general del sistema: pública (solo requiere x-api-key)
export const syncApi = {
    /**
     * GET /sync/system. Si se envían versión y checksum y coinciden con los del servidor,
     * responde UP_TO_DATE sin la lista; si no, RESET con la lista completa.
     */
    getSystemRules: async (meta?: { version: number; checksum: string }): Promise<SystemSyncResponse> => {
        const qs = meta
            ? `?version=${encodeURIComponent(String(meta.version))}&checksum=${encodeURIComponent(meta.checksum)}`
            : '';
        const res = await fetch(`${API_URL}/sync/system${qs}`, {
            headers: { 'x-api-key': API_KEY },
        });
        if (!res.ok) throw new Error(await readError(res, 'No se pudo obtener la lista general'));
        return res.json();
    },
};

/**
 * Interpreta una respuesta de error de GET /sync/custom/device.
 *
 * Solo se considera "desvinculado" o "pendiente" lo que el backend afirma explícitamente
 * (deviceAuthMiddleware). Todo lo demás es un error que NO confirma el estado del vínculo:
 *  - 401 con { message } es de la API key (apiKeyMiddleware), no de la credencial del dispositivo.
 *  - 403 "Token inválido o expirado" es el catch genérico del middleware ante una falla interna.
 *  - 403 de inconsistencia de uuid, 400, 429 y 5xx tampoco prueban una desvinculación.
 */
export function classifyDeviceSyncError(status: number, message: string): DeviceSyncResult {
    const msg = (message || '').toLowerCase();

    if (status === 403 && msg.includes('pendiente')) return { kind: 'state', state: 'pending' };
    if (status === 403 && /desvinculado|revocado/.test(msg)) return { kind: 'state', state: 'unlinked' };
    // La credencial del dispositivo no existe en el backend: ya no es válida
    if (status === 401 && /credencial de dispositivo.*(inv[aá]lida|no registrada)/.test(msg)) {
        return { kind: 'state', state: 'unlinked' };
    }
    return { kind: 'error', status, message };
}

/** GET /sync/custom/device con device_token + device_uuid (ver DeviceSyncResult). */
async function fetchDeviceCustomRules(
    meta?: { timestamp: number; checksum: string }
): Promise<DeviceSyncResult> {
    const token = await deviceSession.getToken();
    if (!token) return { kind: 'state', state: 'unlinked' };
    const uuid = await getOrCreateDeviceUuid();

    let qs = `?device_uuid=${encodeURIComponent(uuid)}`;
    if (meta) {
        qs += `&client_timestamp=${encodeURIComponent(String(meta.timestamp))}`;
        qs += `&client_checksum=${encodeURIComponent(meta.checksum)}`;
    }

    let res: Response;
    try {
        res = await fetch(`${API_URL}/sync/custom/device${qs}`, {
            headers: { 'x-api-key': API_KEY, Authorization: `Bearer ${token}` },
        });
    } catch {
        return { kind: 'offline' };
    }

    if (res.ok) {
        const body = await res.json().catch(() => null);
        const response = body?.data ?? body;
        if (!response?.status) {
            return { kind: 'error', status: res.status, message: 'Respuesta inválida del servidor' };
        }
        return { kind: 'ok', response };
    }
    return classifyDeviceSyncError(res.status, await readError(res, ''));
}

export const deviceApi = {
    fetchCustomRules: fetchDeviceCustomRules,

    /**
     * POST /events: el protegido registra un evento. Requiere device_token y estado 'linked'.
     * El backend normaliza el valor, lo clasifica contra las listas y decide si genera alerta.
     */
    reportEvent: async (event: {
        event_type: 'domain' | 'keyword';
        value: string;
    }): Promise<ReportedEvent> => {
        const token = await deviceSession.getToken();
        if (!token) throw new Error('Este dispositivo no está vinculado.');
        const uuid = await getOrCreateDeviceUuid();

        const res = await fetch(`${API_URL}/events`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': API_KEY,
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
                device_uuid: uuid,
                event_type: event.event_type,
                value: event.value,
                event_time: new Date().toISOString(),
            }),
        });
        if (!res.ok) throw new Error(await readError(res, 'No se pudo registrar el evento'));
        const body = await res.json();
        return body.event;
    },

    /** Confirma la desvinculación. Solo funciona si el responsable la solicitó antes. */
    confirmUnlink: async (): Promise<void> => {
        const token = await deviceSession.getToken();
        const uuid = await getOrCreateDeviceUuid();
        const res = await fetch(`${API_URL}/devices/confirm-unlink`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': API_KEY,
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ device_uuid: uuid }),
        });
        if (!res.ok) throw new Error(await readError(res, 'No se pudo confirmar la desvinculación'));
        await deviceSession.clear();
    },
};
