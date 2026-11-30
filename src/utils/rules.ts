export type RuleType = 'domain' | 'keyword';

/**
 * Normaliza un valor igual que el backend (utils/normalizeDomains.js):
 *  - domain: extrae el hostname, minúsculas y sin "www."
 *  - keyword: trim y minúsculas
 * Debe mantenerse consistente con el backend: lo usan la validación de duplicados
 * y, en la Etapa 3, el simulador de bloqueo.
 */
export function normalizeRuleValue(type: RuleType, raw: string): string {
    const value = raw ?? '';
    if (!value.trim()) return '';

    if (type === 'domain') {
        const trimmed = value.trim();
        let hostname: string;
        try {
            const url = trimmed.startsWith('http') ? trimmed : `https://${trimmed}`;
            hostname = new URL(url).hostname.toLowerCase();
        } catch {
            hostname = trimmed.toLowerCase();
        }
        return hostname.replace(/^www\./, '');
    }

    return value.trim().toLowerCase();
}

/** Devuelve un mensaje de error si el valor no es válido para ese tipo, o null si está bien. */
export function validateRuleValue(type: RuleType, normalized: string): string | null {
    if (!normalized) return 'Ingresá un valor.';
    if (/\s/.test(normalized)) return 'El valor no puede contener espacios.';
    if (type === 'domain' && !normalized.includes('.')) {
        return 'Ingresá un dominio válido, por ejemplo sitio.com.';
    }
    return null;
}

// ---------------------------------------------------------------------------
// Acciones de las reglas
// ---------------------------------------------------------------------------

/** Acción que aplica una regla (tabla `actions` del backend). */
export type RuleAction = 'block' | 'alert' | 'log_only';

/** Regla sincronizada tal como la envía el backend: `{ value, action }`. */
export type RuleEntry = { value: string; action: RuleAction };

/** `action_id` que espera el backend para cada acción (1=block, 2=alert, 3=log_only). */
export const ACTION_ID: Record<RuleAction, number> = { block: 1, alert: 2, log_only: 3 };

const ACTION_BY_ID: Record<number, RuleAction> = { 1: 'block', 2: 'alert', 3: 'log_only' };

/**
 * Acción por defecto cuando una regla no la trae, igual que `mapAction` del backend
 * (sync.services.js): las palabras clave avisan y el resto bloquea.
 */
export function defaultAction(type: RuleType | 'regex'): RuleAction {
    return type === 'keyword' ? 'alert' : 'block';
}

export function isRuleAction(value: unknown): value is RuleAction {
    return value === 'block' || value === 'alert' || value === 'log_only';
}

/** Acción a partir del slug o del action_id que envíe el backend; null si no se reconoce. */
export function parseAction(action: unknown, actionId?: unknown): RuleAction | null {
    if (isRuleAction(action)) return action;
    const byId = ACTION_BY_ID[Number(actionId)];
    return byId ?? null;
}

/**
 * Convierte una regla recibida o guardada al formato `{ value, action }`.
 * Acepta también el formato anterior (string suelto), asignando la acción por defecto
 * del tipo de regla. Devuelve null si la entrada no es interpretable.
 */
export function toRuleEntry(raw: unknown, type: RuleType | 'regex'): RuleEntry | null {
    if (typeof raw === 'string') {
        return raw ? { value: raw, action: defaultAction(type) } : null;
    }
    if (raw && typeof raw === 'object' && typeof (raw as any).value === 'string') {
        const r = raw as { value: string; action?: unknown; action_id?: unknown };
        return { value: r.value, action: parseAction(r.action, r.action_id) ?? defaultAction(type) };
    }
    return null;
}

export function toRuleEntries(list: unknown, type: RuleType | 'regex'): RuleEntry[] {
    if (!Array.isArray(list)) return [];
    return list.map(item => toRuleEntry(item, type)).filter((r): r is RuleEntry => r !== null);
}

/** Etiquetas de las acciones (historial, listas y formularios). */
export const ACTION_LABEL: Record<RuleAction, string> = {
    block: 'Bloqueado',
    alert: 'Alerta',
    log_only: 'Registrado',
};

/** Etiqueta de la acción de un evento; `null` es un evento sin regla coincidente. */
export function actionLabel(action: RuleAction | null): string {
    return action ? ACTION_LABEL[action] : 'Sin coincidencia';
}

/**
 * Busca una regla de la lista oficial (LOTBA) con el mismo tipo y valor normalizado.
 * Es la misma condición con la que el backend rechaza reglas personalizadas duplicadas
 * (HTTP 400 "Esa regla ya existe en la lista general del sistema").
 */
export function findInSystemList(
    type: RuleType,
    normalized: string,
    system: { domain: RuleEntry[]; keyword: RuleEntry[] } | null
): RuleEntry | null {
    if (!system || !normalized) return null;
    const list = type === 'domain' ? system.domain : system.keyword;
    return list.find(r => normalizeRuleValue(type, r.value) === normalized) ?? null;
}
