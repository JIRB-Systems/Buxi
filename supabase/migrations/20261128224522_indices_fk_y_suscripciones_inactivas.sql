-- 1) Llaves foráneas sin índice (avisos del linter de Supabase). Sin índice,
--    borrar una parada, ruta o usuario recorre la tabla hija entera.
create index if not exists idx_alertas_llegada_user_id on public.alertas_llegada (user_id);
create index if not exists idx_alertas_llegada_ruta_id on public.alertas_llegada (ruta_id);
create index if not exists idx_alertas_llegada_parada_id on public.alertas_llegada (parada_id);
create index if not exists idx_paradas_municipales_creado_por on public.paradas_municipales (creado_por);
create index if not exists idx_reportes_pasajero_parada_id on public.reportes_pasajero (parada_id);
create index if not exists idx_viajes_pasajero_ruta_id on public.viajes_pasajero (ruta_id);
create index if not exists idx_viajes_pasajero_ruta2_id on public.viajes_pasajero (ruta2_id);
create index if not exists idx_viajes_pasajero_subir_parada_id on public.viajes_pasajero (subir_parada_id);
create index if not exists idx_viajes_pasajero_bajar_parada_id on public.viajes_pasajero (bajar_parada_id);

-- 2) Empresas inactivas cuya suscripción seguía "activa" y sin fecha de fin:
--    contaban como clientes en las métricas. No se borra nada.
update public.suscripciones s
   set estado = 'cancelada', fecha_fin = current_date
  from public.empresas e
 where e.id = s.empresa_id
   and e.estado = 'inactivo'
   and s.estado = 'activa'
   and s.fecha_fin is null;
