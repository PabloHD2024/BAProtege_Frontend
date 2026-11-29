import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Button from '../components/Button';
import PinEntry from '../components/PinEntry';
import { FigmaScreen, PageTitle, SurfaceCard, FIGMA_COLORS } from '../components';
import { deviceApi, pairingApi, type DeviceLinkState } from '../services/api';
import { deviceSession } from '../services/deviceSession';
import {
    clearDeviceRulesCache,
    syncAllRules,
    type DeviceRulesCache,
    type SystemRulesCache,
} from '../services/rulesSync';
import { notify } from '../utils/notify';
import type { AppScreenProps } from '../navigation/types';

type ViewState = 'loading' | 'unlinked' | DeviceLinkState;

export default function ProtectedHomeScreen({ navigation }: AppScreenProps<'ProtectedHome'>) {
    const [codigo, setCodigo] = useState('');
    const [state, setState] = useState<ViewState>('loading');
    const [busy, setBusy] = useState(false);
    const [syncing, setSyncing] = useState(false);
    // Avisos de sincronización (no implican que se haya perdido el vínculo)
    const [syncMessages, setSyncMessages] = useState<string[]>([]);
    const [revokedNotice, setRevokedNotice] = useState<string | null>(null);
    // Evita enviar el PIN dos veces (doble toque o Enter + clic antes de que cambie `busy`)
    const submitting = useRef(false);
    const [systemRules, setSystemRules] = useState<SystemRulesCache | null>(null);
    const [deviceRules, setDeviceRules] = useState<DeviceRulesCache | null>(null);

    // Valida el vínculo contra el backend y descarga lista general + personalizada.
    // Si algo falla, se conserva y muestra la última lista válida guardada.
    const refreshState = useCallback(async () => {
        setSyncing(true);
        setSyncMessages([]);
        try {
            const hadCredential = !!(await deviceSession.getToken());
            const outcome = await syncAllRules();
            setState(outcome.state);
            setDeviceRules(outcome.custom);
            setSystemRules(outcome.system);
            setSyncMessages(
                [outcome.problem?.message, outcome.systemError].filter((m): m is string => !!m)
            );
            // El backend confirmó que ya no está vinculado y antes sí tenía credencial
            setRevokedNotice(
                outcome.state === 'unlinked' && hadCredential
                    ? 'Este dispositivo fue desvinculado. Ingresá un nuevo código para volver a vincularlo.'
                    : null
            );
        } finally {
            setSyncing(false);
        }
    }, []);

    useEffect(() => {
        refreshState();
    }, [refreshState]);

    const handleVincular = async () => {
        if (submitting.current) return;
        if (codigo.length !== 6) return notify('Error', 'El código debe tener 6 dígitos.');
        submitting.current = true;
        setBusy(true);
        try {
            await pairingApi.consumePairingCode(codigo, 'Dispositivo protegido');
            // Vínculo nuevo: no se arrastran reglas ni estado de un vínculo anterior
            await clearDeviceRulesCache();
            setCodigo('');
            setRevokedNotice(null);
            setDeviceRules(null);
            setState('linked');
            refreshState(); // primera sincronización de reglas
        } catch (error: any) {
            notify('No se pudo vincular', error.message);
        } finally {
            submitting.current = false;
            setBusy(false);
        }
    };

    // Solo confirma una desvinculación que el responsable ya solicitó desde su cuenta
    const handleConfirmUnlink = async () => {
        setBusy(true);
        try {
            await deviceApi.confirmUnlink();
            await clearDeviceRulesCache();
            setDeviceRules(null);
            setState('unlinked');
        } catch (error: any) {
            notify('Desvinculación', error.message);
        } finally {
            setBusy(false);
        }
    };

    // Salida de la pantalla de PIN (p. ej. si se entró por error siendo responsable).
    // Hay que borrar el rol guardado: SplashScreen lo lee y, si sigue en 'protected',
    // volvería a esta pantalla en cada inicio. Solo se ofrece mientras el dispositivo NO
    // está vinculado, para que un dispositivo protegido no pueda salir de su modo.
    const handleBack = async () => {
        if (busy) return;
        try {
            await AsyncStorage.removeItem('@app_role');
        } catch {
            // Si falla el borrado igual se vuelve a la selección de rol
        }
        navigation.replace('RoleSelection');
    };

    if (state === 'loading') {
        return (
            <FigmaScreen>
                <ActivityIndicator color={FIGMA_COLORS.primary} style={{ marginVertical: 60 }} />
            </FigmaScreen>
        );
    }

    if (state === 'unlinked') {
        return (
            <FigmaScreen onBack={handleBack}>
                <PageTitle
                    title="Vincular dispositivo"
                    subtitle="Ingresá el código de 6 dígitos que generó el responsable desde su panel."
                />
                {revokedNotice ? <Text style={styles.warning}>{revokedNotice}</Text> : null}
                <View style={styles.pin}>
                    <PinEntry
                        value={codigo}
                        onChangeText={setCodigo}
                        accessibilityLabel="Código de vinculación de 6 dígitos"
                        masked
                        autoFocus
                        onSubmitEditing={() => {
                            if (codigo.length === 6 && !busy) handleVincular();
                        }}
                    />
                </View>
                <Button
                    label={busy ? 'Validando...' : 'Vincular'}
                    disabled={busy || codigo.length !== 6}
                    onPress={handleVincular}
                />
            </FigmaScreen>
        );
    }

    const fmt = (iso?: string) => (iso ? new Date(iso).toLocaleString('es-AR') : '—');
    const lastUpdate = deviceRules?.updatedAt ?? systemRules?.updatedAt;

    return (
        <FigmaScreen>
            <PageTitle
                title="Dispositivo protegido"
                subtitle={
                    state === 'pending'
                        ? 'El responsable solicitó desvincular este dispositivo.'
                        : 'Este dispositivo está vinculado a la cuenta del responsable.'
                }
            />

            {syncMessages.map(message => (
                <Text key={message} style={styles.warning}>
                    {message}
                </Text>
            ))}

            {state !== 'pending' ? (
                <SurfaceCard>
                    <Text style={styles.cardTitle}>Reglas sincronizadas</Text>
                    <View style={styles.ruleRow}>
                        <Text style={styles.ruleLabel}>Lista general</Text>
                        <Text style={styles.ruleValue}>
                            {systemRules
                                ? `${systemRules.total} reglas · v${systemRules.version}`
                                : 'Sin sincronizar'}
                        </Text>
                    </View>
                    <View style={styles.ruleRow}>
                        <Text style={styles.ruleLabel}>Lista personalizada</Text>
                        <Text style={styles.ruleValue}>
                            {deviceRules
                                ? `${deviceRules.domain.length} dominios · ${deviceRules.keyword.length} palabras`
                                : 'Sin sincronizar'}
                        </Text>
                    </View>
                    <Text style={styles.note}>Última actualización: {fmt(lastUpdate)}</Text>
                </SurfaceCard>
            ) : null}

            <View style={styles.actions}>
                {state === 'pending' ? (
                    <Button
                        label={busy ? 'Confirmando...' : 'Confirmar desvinculación'}
                        disabled={busy}
                        onPress={handleConfirmUnlink}
                    />
                ) : (
                    <>
                        <Button
                            label={syncing ? 'Actualizando...' : 'Actualizar reglas'}
                            disabled={syncing}
                            onPress={refreshState}
                        />
                        <Button
                            label="Simulador de protección"
                            variant="outline"
                            onPress={() => navigation.navigate('ProtectionSimulator')}
                        />
                    </>
                )}
            </View>
        </FigmaScreen>
    );
}

const styles = StyleSheet.create({
    pin: { marginBottom: 14 },
    note: { color: FIGMA_COLORS.muted, fontSize: 12, marginTop: 10 },
    warning: { color: FIGMA_COLORS.warning, fontSize: 13, marginBottom: 12 },
    cardTitle: { color: FIGMA_COLORS.text, fontSize: 15, fontWeight: '700', marginBottom: 8 },
    ruleRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6 },
    ruleLabel: { color: FIGMA_COLORS.muted, fontSize: 13 },
    ruleValue: { color: FIGMA_COLORS.text, fontSize: 13, fontWeight: '600' },
    actions: { gap: 10, marginTop: 20 },
});
