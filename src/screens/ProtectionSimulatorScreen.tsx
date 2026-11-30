import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { ArrowLeft, Ban, Globe2, Lock, ShieldCheck, TriangleAlert } from 'lucide-react-native';
import Button from '../components/Button';
import { FigmaScreen, PageTitle, SurfaceCard, FIGMA_COLORS } from '../components';
import { deviceApi, type DeviceLinkState } from '../services/api';
import {
    getCachedDeviceRules,
    getCachedSystemRules,
    syncAllRules,
    type DeviceRulesCache,
    type SystemRulesCache,
} from '../services/rulesSync';
import {
    describeRegistration,
    evaluateDomain,
    originLabel,
    type DomainEvaluation,
    type EventRegistration,
} from '../utils/protection';
import { actionLabel, type RuleAction } from '../utils/rules';
import { formatDateTime } from '../utils/format';
import type { AppScreenProps } from '../navigation/types';

type Phase =
    | { name: 'browse' }
    | { name: 'result'; evaluation: DomainEvaluation; registration: EventRegistration };

/** Barra de dirección (editable en la pantalla de navegación, solo lectura en el resultado). */
function AddressBar({
    value,
    onChangeText,
    onSubmit,
    readOnly = false,
}: {
    value: string;
    onChangeText?: (text: string) => void;
    onSubmit?: () => void;
    readOnly?: boolean;
}) {
    return (
        <View style={styles.addressBar}>
            <Lock color={FIGMA_COLORS.muted} size={15} />
            <TextInput
                accessibilityLabel="Barra de dirección"
                autoCapitalize="none"
                autoCorrect={false}
                editable={!readOnly}
                keyboardType="url"
                onChangeText={onChangeText}
                onSubmitEditing={onSubmit}
                placeholder="example.com"
                placeholderTextColor={FIGMA_COLORS.muted}
                returnKeyType="go"
                style={[styles.addressInput, Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null]}
                value={value}
            />
        </View>
    );
}

type ResultKind = 'blocked' | 'warning' | 'allowed';

/** Qué ve el usuario según la acción efectiva de la regla. */
function resultKind(action: RuleAction | null): ResultKind {
    if (action === 'block') return 'blocked';
    if (action === 'alert') return 'warning';
    // log_only se registra sin bloquear ni avisar; sin coincidencia no hace nada
    return 'allowed';
}

const RESULT_COPY: Record<ResultKind | 'logged', { title: string; text: string }> = {
    blocked: {
        title: 'Sitio bloqueado',
        text: 'Este contenido fue restringido por la configuración del responsable.',
    },
    warning: {
        title: 'Sitio con advertencia',
        text: 'El acceso no se bloqueó, pero este sitio está marcado para avisarle al responsable.',
    },
    logged: {
        title: 'Sitio no restringido',
        text: 'No se aplica ninguna restricción ni se genera una alerta. El acceso queda registrado en la actividad del dispositivo.',
    },
    allowed: {
        title: 'Sitio no restringido',
        text: 'Este dominio no coincide con ninguna regla activa. No se aplica ninguna restricción ni se genera una alerta.',
    },
};

/** Ventana de navegador ilustrada con el símbolo del resultado. */
function BrowserIllustration({ kind }: { kind: ResultKind }) {
    return (
        <View style={styles.window}>
            <View style={styles.windowBar}>
                <View style={styles.dot} />
                <View style={styles.dot} />
                <View style={styles.dot} />
            </View>
            <View style={styles.windowBody}>
                <View
                    style={[
                        styles.badge,
                        kind === 'blocked' ? styles.badgeBlocked : kind === 'warning' ? styles.badgeWarning : styles.badgeAllowed,
                    ]}
                >
                    {kind === 'blocked' ? (
                        <Ban color={FIGMA_COLORS.danger} size={44} strokeWidth={2.2} />
                    ) : kind === 'warning' ? (
                        <TriangleAlert color={FIGMA_COLORS.warning} size={44} strokeWidth={2.2} />
                    ) : (
                        <ShieldCheck color={FIGMA_COLORS.positive} size={44} strokeWidth={2.2} />
                    )}
                </View>
            </View>
        </View>
    );
}

export default function ProtectionSimulatorScreen({
    navigation,
}: AppScreenProps<'ProtectionSimulator'>) {
    const [address, setAddress] = useState('');
    const [inputError, setInputError] = useState<string | null>(null);
    const [system, setSystem] = useState<SystemRulesCache | null>(null);
    const [custom, setCustom] = useState<DeviceRulesCache | null>(null);
    const [linkState, setLinkState] = useState<DeviceLinkState | null>(null);
    const [syncing, setSyncing] = useState(false);
    const [syncMessages, setSyncMessages] = useState<string[]>([]);
    const [phase, setPhase] = useState<Phase>({ name: 'browse' });
    // Identifica la simulación en curso: un registro que termina tarde no pisa una simulación nueva
    const runId = useRef(0);

    const sync = useCallback(async () => {
        setSyncing(true);
        setSyncMessages([]);
        try {
            const outcome = await syncAllRules();
            setSystem(outcome.system);
            setCustom(outcome.custom);
            setLinkState(outcome.state);
            setSyncMessages(
                [outcome.problem?.message, outcome.systemError].filter((m): m is string => !!m)
            );
        } finally {
            setSyncing(false);
        }
    }, []);

    useEffect(() => {
        // Muestra primero lo guardado y después actualiza contra el backend.
        // Lo guardado solo se aplica si todavía no llegaron datos más recientes de la sincronización.
        Promise.all([getCachedSystemRules(), getCachedDeviceRules()]).then(([s, c]) => {
            setSystem(current => current ?? s);
            setCustom(current => current ?? c);
        });
        sync();
        return () => {
            runId.current += 1;
        };
    }, [sync]);

    const hasRules = system !== null || custom !== null;

    const skipReason = (): string => {
        if (linkState === 'pending') {
            return 'La desvinculación de este dispositivo está pendiente: no se registró ningún evento.';
        }
        if (linkState === 'unlinked') {
            return 'Este dispositivo no está vinculado: no se registró ningún evento.';
        }
        return 'No se pudo verificar el vínculo del dispositivo: no se registró ningún evento.';
    };

    // "Ingresar": evalúa con las reglas locales y registra el evento de prueba en el backend
    const enter = () => {
        const evaluation = evaluateDomain(address, system, custom);
        if (evaluation.error) {
            setInputError(evaluation.error);
            return;
        }
        setInputError(null);

        const id = ++runId.current;
        if (linkState !== 'linked') {
            setPhase({ name: 'result', evaluation, registration: { status: 'skipped', reason: skipReason() } });
            return;
        }

        setPhase({ name: 'result', evaluation, registration: { status: 'registering' } });
        const update = (registration: EventRegistration) => {
            if (runId.current !== id) return;
            setPhase(current => (current.name === 'result' ? { ...current, registration } : current));
        };
        // Se envía el dominio normalizado; el backend lo clasifica con sus propias listas
        deviceApi
            .reportEvent({ event_type: 'domain', value: evaluation.normalized })
            .then(event => update({ status: 'ok', event }))
            .catch(e => update({ status: 'error', message: e?.message || 'error desconocido' }));
    };

    const backToBrowser = (clear: boolean) => {
        runId.current += 1;
        if (clear) setAddress('');
        setPhase({ name: 'browse' });
    };

    // ---------------------------------------------------------------- resultado
    if (phase.name === 'result') {
        const { evaluation, registration } = phase;
        const kind = resultKind(evaluation.action);
        const matched = evaluation.action !== null;
        const copy = RESULT_COPY[evaluation.action === 'log_only' ? 'logged' : kind];
        const titleColor =
            kind === 'blocked' ? FIGMA_COLORS.danger : kind === 'warning' ? FIGMA_COLORS.warning : FIGMA_COLORS.positive;
        const view = describeRegistration(evaluation.action, registration);
        const toneColor =
            view.tone === 'success'
                ? FIGMA_COLORS.positive
                : view.tone === 'warning'
                    ? FIGMA_COLORS.warning
                    : FIGMA_COLORS.muted;

        return (
            <FigmaScreen onBack={() => backToBrowser(false)}>
                <View style={styles.navRow}>
                    <TouchableOpacity
                        accessibilityLabel="Volver"
                        accessibilityRole="button"
                        onPress={() => backToBrowser(false)}
                        style={styles.navBack}
                    >
                        <ArrowLeft color={FIGMA_COLORS.primary} size={20} />
                    </TouchableOpacity>
                    <View style={styles.flex}>
                        <AddressBar readOnly value={evaluation.normalized} />
                    </View>
                </View>

                <BrowserIllustration kind={kind} />

                <Text style={[styles.resultTitle, { color: titleColor }]}>{copy.title}</Text>
                <Text style={styles.resultText}>{copy.text}</Text>

                <SurfaceCard style={styles.infoCard}>
                    <View style={styles.row}>
                        <Text style={styles.label}>{kind === 'blocked' ? 'Dominio bloqueado' : 'Dominio evaluado'}</Text>
                        <Text style={styles.value}>{evaluation.normalized}</Text>
                    </View>
                    <View style={styles.row}>
                        <Text style={styles.label}>{matched ? 'Origen de la regla' : 'Reglas evaluadas'}</Text>
                        <Text style={styles.value}>
                            {matched ? originLabel(evaluation.matches) : 'Lista general y personalizada'}
                        </Text>
                    </View>
                    {matched ? (
                        <View style={styles.row}>
                            <Text style={styles.label}>Acción de la regla</Text>
                            <Text style={styles.value}>{actionLabel(evaluation.action)}</Text>
                        </View>
                    ) : null}
                    {evaluation.priorityConflict ? (
                        <Text style={styles.warning}>
                            Este dominio está en las dos listas con acciones distintas. Todavía no está definido cuál
                            prevalece: se muestra la de la lista general y el resultado puede no coincidir con el
                            backend.
                        </Text>
                    ) : null}
                </SurfaceCard>

                <View style={[styles.notice, { borderColor: toneColor }]}>
                    {view.confirmed ? <Text style={[styles.noticeTitle, { color: toneColor }]}>Confirmado por el backend</Text> : null}
                    {view.inconsistent ? <Text style={[styles.noticeTitle, { color: toneColor }]}>Inconsistencia detectada</Text> : null}
                    {view.messages.map(message => (
                        <Text key={message} style={styles.noticeText}>
                            {message}
                        </Text>
                    ))}
                </View>

                <Text style={styles.simNote}>
                    Simulación web: no se abrió el sitio ni se interceptó la navegación real del dispositivo.
                </Text>

                <View style={styles.actions}>
                    <Button label="Entendido" onPress={() => backToBrowser(true)} />
                    <Button label="Volver" variant="outline" onPress={() => backToBrowser(false)} />
                </View>
            </FigmaScreen>
        );
    }

    // --------------------------------------------------------------- navegación
    return (
        <FigmaScreen onBack={() => navigation.goBack()}>
            <PageTitle
                title="Simulación de navegación"
                subtitle="Ingresá un sitio para simular el acceso desde el dispositivo protegido"
            />

            <SurfaceCard>
                <View style={styles.cardHeader}>
                    <Globe2 color={FIGMA_COLORS.primary} size={18} />
                    <Text style={styles.cardTitle}>Navegador simulado</Text>
                </View>
                <AddressBar
                    value={address}
                    onChangeText={text => {
                        setAddress(text);
                        if (inputError) setInputError(null);
                    }}
                    onSubmit={() => {
                        if (address.trim() && hasRules && !syncing) enter();
                    }}
                />
                {inputError ? <Text style={styles.error}>{inputError}</Text> : null}
                <View style={styles.gap}>
                    <Button label="Ingresar" disabled={!address.trim() || !hasRules || syncing} onPress={enter} />
                </View>
                <Text style={styles.simNote}>
                    Simulación web: no se abre el sitio ni se intercepta la navegación real. Solo se evalúa el
                    dominio con las reglas sincronizadas.
                </Text>
                {!hasRules && !syncing ? (
                    <Text style={styles.warning}>Sincronizá las reglas antes de ingresar un sitio.</Text>
                ) : null}
            </SurfaceCard>

            <SurfaceCard style={styles.rulesCard}>
                <Text style={styles.cardTitle}>Reglas sincronizadas</Text>
                <View style={styles.row}>
                    <Text style={styles.label}>Lista general</Text>
                    <Text style={styles.value}>
                        {system ? `${system.domain.length} dominios · v${system.version}` : 'Sin sincronizar'}
                    </Text>
                </View>
                <View style={styles.row}>
                    <Text style={styles.label}>Lista personalizada</Text>
                    <Text style={styles.value}>
                        {custom ? `${custom.domain.length} dominios` : 'Sin sincronizar'}
                    </Text>
                </View>
                <Text style={styles.note}>
                    Última actualización: {formatDateTime(custom?.updatedAt ?? system?.updatedAt)}
                </Text>
                {syncMessages.map(message => (
                    <Text key={message} style={styles.warning}>
                        {message}
                    </Text>
                ))}
                {linkState === 'pending' || linkState === 'unlinked' ? (
                    <Text style={styles.warning}>
                        Este dispositivo no está vinculado activamente: no se podrán registrar eventos.
                    </Text>
                ) : null}
                <View style={styles.gap}>
                    <Button
                        label={syncing ? 'Actualizando...' : 'Actualizar reglas'}
                        variant="outline"
                        disabled={syncing}
                        onPress={sync}
                    />
                </View>
                <Text style={styles.note}>
                    Tipos de reglas: esta demostración simula únicamente dominios con coincidencia exacta. Las
                    palabras clave y las expresiones regulares se guardan y sincronizan, pero todavía no se
                    evalúan acá.
                </Text>
            </SurfaceCard>
        </FigmaScreen>
    );
}

const styles = StyleSheet.create({
    flex: { flex: 1 },
    gap: { marginTop: 12 },
    cardHeader: { alignItems: 'center', flexDirection: 'row', gap: 8, marginBottom: 12 },
    cardTitle: { color: FIGMA_COLORS.text, fontSize: 15, fontWeight: '700' },
    rulesCard: { marginTop: 14 },
    addressBar: {
        alignItems: 'center',
        backgroundColor: FIGMA_COLORS.background,
        borderColor: FIGMA_COLORS.border,
        borderRadius: 24,
        borderWidth: 1,
        flexDirection: 'row',
        gap: 8,
        height: 46,
        paddingHorizontal: 14,
    },
    addressInput: { color: FIGMA_COLORS.text, flex: 1, fontSize: 14, height: 44 },
    navRow: { alignItems: 'center', flexDirection: 'row', gap: 10, marginBottom: 16 },
    navBack: {
        alignItems: 'center',
        backgroundColor: FIGMA_COLORS.softPurple,
        borderRadius: 20,
        height: 40,
        justifyContent: 'center',
        width: 40,
    },
    window: {
        backgroundColor: FIGMA_COLORS.surface,
        borderColor: FIGMA_COLORS.border,
        borderRadius: 16,
        borderWidth: 1,
        marginBottom: 18,
        overflow: 'hidden',
    },
    windowBar: {
        alignItems: 'center',
        backgroundColor: FIGMA_COLORS.background,
        borderBottomColor: FIGMA_COLORS.border,
        borderBottomWidth: 1,
        flexDirection: 'row',
        gap: 6,
        height: 30,
        paddingHorizontal: 12,
    },
    dot: { backgroundColor: FIGMA_COLORS.border, borderRadius: 4, height: 8, width: 8 },
    windowBody: { alignItems: 'center', justifyContent: 'center', paddingVertical: 32 },
    badge: { alignItems: 'center', borderRadius: 48, height: 96, justifyContent: 'center', width: 96 },
    badgeBlocked: { backgroundColor: FIGMA_COLORS.softPurple },
    badgeAllowed: { backgroundColor: FIGMA_COLORS.positiveSoft },
    badgeWarning: { backgroundColor: '#FDF3E1' },
    resultTitle: { fontSize: 26, fontWeight: '800', marginBottom: 8, textAlign: 'center' },
    resultText: {
        color: FIGMA_COLORS.muted,
        fontSize: 14,
        lineHeight: 21,
        marginBottom: 16,
        textAlign: 'center',
    },
    infoCard: { marginBottom: 12 },
    row: { flexDirection: 'row', gap: 12, justifyContent: 'space-between', paddingVertical: 6 },
    label: { color: FIGMA_COLORS.muted, fontSize: 13 },
    value: { color: FIGMA_COLORS.text, flexShrink: 1, fontSize: 13, fontWeight: '600', textAlign: 'right' },
    notice: {
        backgroundColor: FIGMA_COLORS.surface,
        borderLeftWidth: 4,
        borderRadius: 12,
        gap: 4,
        marginBottom: 10,
        padding: 12,
    },
    noticeTitle: { fontSize: 12, fontWeight: '800', textTransform: 'uppercase' },
    noticeText: { color: FIGMA_COLORS.text, fontSize: 13, lineHeight: 19 },
    simNote: { color: FIGMA_COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 12 },
    note: { color: FIGMA_COLORS.muted, fontSize: 12, lineHeight: 18, marginTop: 10 },
    warning: { color: FIGMA_COLORS.warning, fontSize: 12, lineHeight: 18, marginTop: 8 },
    error: { color: FIGMA_COLORS.danger, fontSize: 12, marginTop: 8 },
    actions: { gap: 10, marginTop: 16 },
});
