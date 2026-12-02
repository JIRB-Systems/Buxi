import { Bus } from '../../../core/models/transport.model';
import { UserProfile } from '../../../core/models/user-profile.model';
import { evaluarPreparacionRuta } from './preparacion-ruta';

describe('Preparación de ruta', () => {
  const bus: Bus = {
    id: 'bus', empresa_id: 'empresa', ruta_id: 'ruta', placa: 'BUS-01',
    numero_unidad: '01', capacidad: 40, chofer_id: 'chofer', estado: 'activo',
  };
  const chofer: UserProfile = {
    id: 'chofer', empresa_id: 'empresa', nombre_completo: 'Chofer de prueba',
    correo: 'chofer@example.com', telefono: null, provincia: null, foto_url: null,
    created_at: '', rol: 'chofer', estado: 'activo',
  };
  const datos = { paradas: 2, horarios: 1 };

  it('elige el bus disponible con chofer activo y su señal más reciente', () => {
    const otro = { ...bus, id: 'otro-bus', chofer_id: 'otro-chofer' };
    const lista = evaluarPreparacionRuta('ruta', datos, [bus, otro], [chofer, { ...chofer, id: 'otro-chofer' }], {
      bus: { ts: 10 }, 'otro-bus': { ts: 20 },
    });
    expect(lista.bus?.id).toBe('otro-bus');
    expect(lista.chofer?.id).toBe('otro-chofer');
    expect(lista.gps).toBe(20);
    expect(lista.completados).toBe(5);
  });

  it('ignora señales de un bus con chofer suspendido, en taller o de otra ruta', () => {
    const buses = [
      bus,
      { ...bus, id: 'suspendido', chofer_id: 'suspendido' },
      { ...bus, id: 'taller', estado: 'mantenimiento' },
      { ...bus, id: 'otra-ruta', ruta_id: 'otra' },
    ];
    const choferes = [chofer, { ...chofer, id: 'suspendido', estado: 'suspendido' as const }];
    const lista = evaluarPreparacionRuta('ruta', datos, buses, choferes, {
      suspendido: { ts: 30 }, taller: { ts: 40 }, 'otra-ruta': { ts: 50 },
    });
    expect(lista.bus?.id).toBe('bus');
    expect(lista.gps).toBeUndefined();
    expect(lista.completados).toBe(4);
  });
});
