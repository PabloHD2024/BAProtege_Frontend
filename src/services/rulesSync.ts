import AsyncStorage from '@react-native-async-storage/async-storage';
import { deviceApi, syncApi, type DeviceLinkState } from './api';
import { deviceSession } from './deviceSession';

// Las listas pueden ser grandes y no son secretas: AsyncStorage (SecureStore nativo
// tiene un límite de tamaño muy bajo).
const SYSTEM_KEY = 'lotba_rules_system';
const DEVICE_KEY = 'lotba_rules_custom_device';
// Último estado del vínculo confirmado por el backend ('linked' | 'pending')
const LINK_STATE_KEY = 'lotba_link_state';

export type SystemRulesCache = {
    version: number;
    checksum: string;
    total: number;
    domain: string[];
    keyword: string[];
    regex: string[];
    /** Última vez que se verificó/actualizó con éxito contra el backend (ISO, hora local del dispositivo). */
    updatedAt: string;
};

export type DeviceRulesCache = {
    timestamp: number;
    checksum: string;
    total: number;
    domain: string[];
    keyword: string[];
    updatedAt: string;
};

async function readJson<T>(key: string): Promise<T | null> {
    try {
        const raw = await AsyncStorage.getItem(key);
        return raw ? (JSON.parse(raw) as T) : null;
    } catch {
        return null;
    }
}

async function writeJson(key: string, value: unknown): Promise<void> {
    try {
        await AsyncStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
        console.warn('[rulesSync] no se pudo guardar', key, e);
    }
}

export const getCachedSystemRules = () => readJson<SystemRulesCache>(SYSTEM_KEY);
export const getCachedDeviceRules = () => readJson<DeviceRulesCache>(DEVICE_KEY);

/**
 * Borra los datos de sincronización del dispositivo (reglas personalizadas y último estado
 * conocido). Se usa al vincularse con un nuevo PIN, para no arrastrar datos de un vínculo anterior.
 */
export async function clearDeviceRulesCache(): Promise<void> {
    await AsyncStorage.removeItem(DEVICE_KEY).catch(() => {});
    await AsyncStorage.removeItem(LINK_STATE_KEY).catch(() => {});
}

/** El backend confirmó la desvinculación: se olvida todo lo asociado a ese vínculo, incluida la credencial. */
export async function forgetDeviceLink(): Promise<void> {
    await clearDeviceRulesCache();
    await deviceSession.clear().catch(() => {});
}

async function getLastLinkState(): Promise<'linked' | 'pending' | null> {
    const value = await AsyncStorage.getItem(LINK_STATE_KEY).catch(() => null);
    return value === 'linked' || value === 'pending' ? value : null;
}

async function setLastLinkState(state: 'linked' | 'pending'): Promise<void> {
    await AsyncStorage.setItem(LINK_STATE_KEY, state).catch(() => {});
}

/**
 * Sincroniza la lista general. Envía versión + checksum guardados: si el backend responde
 * UP_TO_DATE se conserva la lista; si responde RESET se reemplaza completa.
 * Ante un error de red/HTTP lanza y deja intacta la última lista válida.
 */
export async function syncSystemRules(): Promise<SystemRulesCache> {
    const cached = await getCachedSystemRules();
    const res = await syncApi.getSystemRules(
        cached ? { version: cached.version, checksum: cached.checksum } : undefined
    );
    const updatedAt = new Date().toISOString();

    if (res.status === 'UP_TO_DATE' && cached) {
        const refreshed = { ...cached, updatedAt };
        await writeJson(SYSTEM_KEY, refreshed);
        return refreshed;
    }

    if (!res.data) {
        // UP_TO_DATE sin cache local no debería ocurrir; pedimos la lista completa
        if (cached === null && res.status === 'UP_TO_DATE') {
            const full = await syncApi.getSystemRules();
            if (!full.data) throw new Error('Respuesta inválida de la lista general');
            return storeSystem(full, updatedAt);
        }
        throw new Error('Respuesta inválida de la lista general');
    }
    return storeSystem(res, updatedAt);
}

async function storeSystem(
    res: Awaited<ReturnType<typeof syncApi.getSystemRules>>,
    updatedAt: string
): Promise<SystemRulesCache> {
    const d = res.data!;
    const next: SystemRulesCache = {
        version: res.current_version,
        checksum: res.checksum,
        total: d.total,
        domain: d.domain ?? [],
        keyword: d.keyword ?? [],
        regex: d.regex ?? [],
        updatedAt,
    };
    await writeJson(SYSTEM_KEY, next);
    return next;
}

/** Motivo por el que no se pudieron actualizar las reglas (se conservan las últimas válidas). */
export type SyncProblem = { kind: 'offline' | 'server'; message: string };

export type DeviceSyncOutcome = {
    /** Estado del vínculo: el confirmado por el backend o, si no se pudo consultar, el último conocido. */
    state: DeviceLinkState;
    rules: DeviceRulesCache | null;
    /** Distinto de null cuando no se pudo sincronizar; no implica que el vínculo se haya perdido. */
    problem: SyncProblem | null;
};

const OFFLINE_MESSAGE =
    'Sin conexión: no se pudieron actualizar las reglas. Se usan las últimas reglas guardadas.';

/**
 * Sincroniza la lista personalizada del dispositivo protegido (device_token + device_uuid).
 *
 * Solo se pierde el vínculo (y se borran sus datos) cuando el backend LO CONFIRMA. Ante un
 * error de servidor o de conexión se conservan las últimas reglas y el último estado conocido,
 * incluida una desvinculación pendiente.
 */
export async function syncDeviceRules(): Promise<DeviceSyncOutcome> {
    const cached = await getCachedDeviceRules();
    const lastState = await getLastLinkState();
    const result = await deviceApi.fetchCustomRules(
        cached ? { timestamp: cached.timestamp, checksum: cached.checksum } : undefined
    );

    // Sin conexión o error que no confirma nada: se mantiene lo último que se sabía
    if (result.kind === 'offline') {
        return {
            state: lastState ?? 'linked',
            rules: cached,
            problem: { kind: 'offline', message: OFFLINE_MESSAGE },
        };
    }
    if (result.kind === 'error') {
        return {
            state: lastState ?? 'linked',
            rules: cached,
            problem: {
                kind: 'server',
                message: `El servidor no pudo actualizar las reglas (código ${result.status}). Se usan las últimas reglas guardadas.`,
            },
        };
    }

    // Estado confirmado por el backend
    if (result.kind === 'state') {
        if (result.state === 'unlinked') {
            await forgetDeviceLink();
            return { state: 'unlinked', rules: null, problem: null };
        }
        await setLastLinkState('pending');
        return { state: 'pending', rules: cached, problem: null };
    }

    await setLastLinkState('linked');
    const res = result.response;
    const updatedAt = new Date().toISOString();

    if (res.status === 'UP_TO_DATE' && cached) {
        const refreshed = { ...cached, updatedAt };
        await writeJson(DEVICE_KEY, refreshed);
        return { state: 'linked', rules: refreshed, problem: null };
    }

    if (res.status === 'UP_TO_DATE' || !res.data) {
        // Sin cache local o sin datos: volvemos a pedir la lista completa
        const full = await deviceApi.fetchCustomRules();
        if (full.kind !== 'ok' || !full.response.data) {
            return {
                state: 'linked',
                rules: cached,
                problem: { kind: 'server', message: 'No se pudo descargar la lista completa de reglas.' },
            };
        }
        return { state: 'linked', rules: await storeDevice(full.response, updatedAt), problem: null };
    }

    return { state: 'linked', rules: await storeDevice(res, updatedAt), problem: null };
}

async function storeDevice(
    res: { current_timestamp: number; checksum: string; data?: { total: number; domain: string[]; keyword: string[] } },
    updatedAt: string
): Promise<DeviceRulesCache> {
    const d = res.data!;
    const next: DeviceRulesCache = {
        timestamp: res.current_timestamp,
        checksum: res.checksum,
        total: d.total,
        domain: d.domain ?? [],
        keyword: d.keyword ?? [],
        updatedAt,
    };
    await writeJson(DEVICE_KEY, next);
    return next;
}

export type SyncAllOutcome = {
    state: DeviceLinkState;
    system: SystemRulesCache | null;
    custom: DeviceRulesCache | null;
    /** Problema al sincronizar la lista personalizada (se conservan las últimas reglas válidas). */
    problem: SyncProblem | null;
    /** Problema al actualizar la lista general (se conserva la última guardada). */
    systemError: string | null;
};

/**
 * Valida el vínculo y sincroniza la lista personalizada y la general en un solo paso.
 * Siempre devuelve la última lista válida disponible, aunque la actualización falle.
 */
export async function syncAllRules(): Promise<SyncAllOutcome> {
    const device = await syncDeviceRules();
    let system = await getCachedSystemRules();
    let systemError: string | null = null;

    // La lista general es pública; se actualiza mientras el dispositivo no esté desvinculado
    if (device.state !== 'unlinked') {
        try {
            system = await syncSystemRules();
        } catch (e: any) {
            // fetch falla con TypeError cuando no hay conexión
            systemError =
                e instanceof TypeError
                    ? 'Sin conexión: no se pudo actualizar la lista general. Se usa la última guardada.'
                    : e?.message || 'No se pudo actualizar la lista general.';
        }
    }
    return { state: device.state, system, custom: device.rules, problem: device.problem, systemError };
}
