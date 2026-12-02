import type { Bus } from '../../../core/models/transport.model';
import type { UserProfile } from '../../../core/models/user-profile.model';
import type { DatosRuta } from '../../../core/services/admin-empresa.service';

export function evaluarPreparacionRuta(
  rutaId: string,
  datos: DatosRuta | undefined,
  buses: Bus[],
  choferes: UserProfile[],
  senales: Record<string, { ts: number }>,
) {
  const disponibles = buses.filter(b =>
    b.ruta_id === rutaId && (b.estado === 'activo' || b.estado === 'en_ruta'),
  );
  const activos = new Map(choferes.filter(c => c.estado === 'activo').map(c => [c.id, c]));
  let bus: Bus | undefined = disponibles[0];
  let chofer: UserProfile | undefined;
  let gps: number | undefined;
  for (const candidato of disponibles) {
    const asignado = candidato.chofer_id ? activos.get(candidato.chofer_id) : undefined;
    if (!asignado) continue;
    const ts = senales[candidato.id]?.ts;
    if (!chofer || (ts !== undefined && (gps === undefined || ts > gps))) {
      bus = candidato;
      chofer = asignado;
      gps = ts;
    }
  }

  const paradas = datos?.paradas;
  const horarios = datos?.horarios;
  const completados = [
    paradas !== undefined && paradas >= 2,
    horarios !== undefined && horarios > 0,
    !!bus,
    !!chofer,
    gps !== undefined,
  ].filter(Boolean).length;
  return { paradas, horarios, bus, chofer, gps, completados };
}

export type PreparacionRuta = ReturnType<typeof evaluarPreparacionRuta>;
