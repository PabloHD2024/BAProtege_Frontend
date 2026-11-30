import AsyncStorage from '@react-native-async-storage/async-storage';
import { deviceApi, syncApi, type DeviceLinkState, type DeviceSyncResponse } from './api';
import { deviceSession } from './deviceSession';
import { toRuleEntries, type RuleEntry } from '../utils/rules';

// Las listas pueden ser grandes y no son secretas: AsyncStorage (SecureStore nativo
// tiene un límite de tamaño muy bajo).
const SYSTEM_KEY = 'lotba_rules_system';
const DEVICE_KEY = 'lotba_rules_custom_device';
// Último estado del vínculo confirmado por el backend ('linked' | 'pending')
const LINK_STATE_KEY = 'lotba_link_state';

/**
 * Formato de las listas guardadas. La versión 2 guarda cada regla como `{ value, action }`;
 * la anterior (sin `format`) guardaba solo strings.
 */
const CACHE_FORMAT = 2;

export type SystemRulesCache = {
    format: typeof CACHE_FORMAT;
    version: number;
    checksum: string;
    total: number;
    domain: RuleEntry[];
    keyword: RuleEntry[];
    regex: RuleEntry[];
    /** Última vez que se verificó/actualizó con éxito contra el backend (ISO, hora local del dispositivo). */
    updatedAt: string;
};

export type DeviceRulesCache = {
    format: typeof CACHE_FORMAT;
    timestamp: number;
    checksum: string;
    total: number;
    domain: RuleEntry[];
    keyword: RuleEntry[];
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

/**
 * Migra una lista guardada con el formato anterior (arrays de strings).
 *
 * Las reglas se conservan con la acción por defecto de su tipo (como hace el backend cuando
 * una regla no tiene acción), para seguir protegiendo sin conexión. La versión/timestamp y
 * el checksum se invalidan: así la próxima sincronización no puede responder UP_TO_DATE y
 * descarga la lista completa con las acciones reales.
 */
function migrateSystem(raw: any): SystemRulesCache | null {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.format === CACHE_FORMAT) return raw as SystemRulesCache;
    const domain = toRuleEntries(raw.domain, 'domain');
    const keyword = toRuleEntries(raw.keyword, 'keyword');
    const regex = toRuleEntries(raw.regex, 'regex');
    return {
        format: CACHE_FORMAT,
        version: -1,
        checksum: '',
        total: domain.length + keyword.length + regex.length,
        domain,
        keyword,
        regex,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(),
    };
}

function migrateDevice(raw: any): DeviceRulesCache | null {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.format === CACHE_FORMAT) return raw as DeviceRulesCache;
    const domain = toRuleEntries(raw.domain, 'domain');
    const keyword = toRuleEntries(raw.keyword, 'keyword');
    return {
        format: CACHE_FORMAT,
        timestamp: 0,
        checksum: '',
        total: domain.length + keyword.length,
        domain,
        keyword,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(),
    };
}

export const getCachedSystemRules = async () => migrateSystem(await readJson<unknown>(SYSTEM_KEY));
export const getCachedDeviceRules = async () => migrateDevice(await readJson<unknown>(DEVICE_KEY));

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
    // Si el backend todavía envía strings (despliegue anterior), se asigna la acción por defecto
    const next: SystemRulesCache = {
        format: CACHE_FORMAT,
        version: res.current_version,
        checksum: res.checksum,
        total: d.total,
        domain: toRuleEntries(d.domain, 'domain'),
        keyword: toRuleEntries(d.keyword, 'keyword'),
        regex: toRuleEntries(d.regex, 'regex'),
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
    res: DeviceSyncResponse,
    updatedAt: string
): Promise<DeviceRulesCache> {
    const d = res.data!;
    const next: DeviceRulesCache = {
        format: CACHE_FORMAT,
        timestamp: res.current_timestamp,
        checksum: res.checksum,
        total: d.total,
        domain: toRuleEntries(d.domain, 'domain'),
        keyword: toRuleEntries(d.keyword, 'keyword'),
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
