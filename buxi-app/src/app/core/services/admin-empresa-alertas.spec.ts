import { AdminEmpresaService, ALERTAS_DEFECTO } from './admin-empresa.service';

// Alertas configurables y atrasos (reunión del 2 dic 2026): sin fila guardada
// valen los avisos de siempre, un guardado que RLS frena no pasa en silencio,
// y los atrasos son solo de la empresa y con viaje en curso.
describe('AdminEmpresaService · alertas y atrasos', () => {
  let service: AdminEmpresaService;
  let fila: any;
  let upsertDevuelve: { data: any; error: any };
  let enVivo: any[];

  beforeEach(() => {
    service = new AdminEmpresaService();
    fila = null;
    upsertDevuelve = { data: [{ empresa_id: 'e1' }], error: null };
    enVivo = [];
    (service as any).supabase = {
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: fila, error: null }) }) }),
        upsert: () => ({ select: async () => upsertDevuelve }),
      }),
      rpc: async () => ({ data: enVivo, error: null }),
    };
  });

  it('sin configuración guardada usa los avisos de siempre', async () => {
    const c = await service.getConfigAlertas('e1');
    expect(c).toEqual(ALERTAS_DEFECTO);
    expect(c.sin_senal_seg).toBe(45);
  });

  it('lo guardado pisa solo lo que cambió', async () => {
    fila = { empresa_id: 'e1', sin_senal_seg: 120, sonido: true };
    const c = await service.getConfigAlertas('e1');
    expect(c.sin_senal_seg).toBe(120);
    expect(c.sonido).toBeTrue();
    expect(c.avisar_gps).toBeTrue();
  });

  it('si RLS no deja guardar (cero filas) avisa en vez de callar', async () => {
    upsertDevuelve = { data: [], error: null };
    await expectAsync(service.guardarConfigAlertas('e1', ALERTAS_DEFECTO)).toBeRejectedWithError(/permiso/);
  });

  it('los atrasos son solo de la empresa y con atraso calculado', async () => {
    enVivo = [
      { empresa_id: 'e1', bus_id: 'b1', placa: 'AB-1', retraso_min: 12 },
      { empresa_id: 'e1', bus_id: 'b2', placa: 'AB-2', retraso_min: null },
      { empresa_id: 'otra', bus_id: 'b3', placa: 'ZZ-9', retraso_min: 30 },
    ];
    const a = await service.getAtrasos('e1');
    expect(a).toEqual([{ bus_id: 'b1', placa: 'AB-1', retraso_min: 12 }]);
  });
});
