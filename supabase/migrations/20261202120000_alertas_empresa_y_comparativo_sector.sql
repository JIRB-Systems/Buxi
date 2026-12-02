-- Dos pedidos de la reunión del 2 dic 2026 sobre el panel de empresa:
--
-- 1) ALERTAS CONFIGURABLES (empresa_alertas)
--    Hasta ahora el panel avisaba siempre lo mismo y con el mismo umbral: un
--    bus "sin señal" a los 45 s. Una empresa con rutas por zonas sin cobertura
--    recibía avisos que no le servían. Acá cada empresa elige qué avisos ve y
--    con qué umbral. Las emergencias del botón de pánico NO se pueden apagar:
--    no hay columna para eso a propósito.
--    Sin fila = valores por defecto (los de antes), así que nada cambia para
--    quien no toca la configuración.
--
-- 2) COMPARACIÓN CON EL SECTOR (comparativo_sector)
--    La empresa ve su puntualidad, viajes por bus y cancelaciones contra el
--    promedio de las demás empresas activas en el mismo período. Nunca se
--    muestra otra empresa por nombre, y si hay menos de 3 empresas más con
--    viajes en el período no se da el promedio: con una o dos se podría
--    deducir el número de un competidor.

create table if not exists public.empresa_alertas (
  empresa_id uuid primary key references public.empresas(id) on delete cascade,
  avisar_sin_senal boolean not null default true,
  sin_senal_seg integer not null default 45 check (sin_senal_seg between 30 and 900),
  avisar_atraso boolean not null default false,
  atraso_min integer not null default 10 check (atraso_min between 3 and 60),
  avisar_ruta_sin_bus boolean not null default true,
  avisar_bus_sin_chofer boolean not null default true,
  avisar_gps boolean not null default true,
  avisar_sin_precio boolean not null default true,
  sonido boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.empresa_alertas enable row level security;

create policy empresa_alertas_select on public.empresa_alertas
  for select to authenticated
  using (empresa_id = (select public.get_my_empresa_id())
         or (select public.get_my_role()) = 'admin_jirb');

create policy empresa_alertas_insert on public.empresa_alertas
  for insert to authenticated
  with check (empresa_id = (select public.get_my_empresa_id())
              and (select public.get_my_role()) = 'admin_empresa');

create policy empresa_alertas_update on public.empresa_alertas
  for update to authenticated
  using (empresa_id = (select public.get_my_empresa_id())
         and (select public.get_my_role()) = 'admin_empresa')
  with check (empresa_id = (select public.get_my_empresa_id()));

grant select, insert, update on public.empresa_alertas to authenticated;

create or replace function public.comparativo_sector(p_desde date, p_hasta date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_emp uuid := public.get_my_empresa_id();
  v_ini timestamptz;
  v_fin timestamptz;
  r jsonb;
begin
  if v_emp is null then
    raise exception 'No hay una empresa activa para esta cuenta' using errcode = '42501';
  end if;
  if p_desde is null or p_hasta is null or p_hasta < p_desde or p_hasta - p_desde > 366 then
    raise exception 'Período inválido' using errcode = '22023';
  end if;
  v_ini := p_desde::timestamp at time zone 'America/Costa_Rica';
  v_fin := (p_hasta + 1)::timestamp at time zone 'America/Costa_Rica';

  -- Las mismas reglas que informe_empresa: salida contra la programada más
  -- cercana del mismo tipo de día, a tiempo = de 2 min antes a 5 después.
  with v as (
    select b.empresa_id, vi.bus_id, vi.ruta_id, vi.estado,
           (vi.inicio at time zone 'America/Costa_Rica') as local
    from public.viajes vi
    join public.buses b on b.id = vi.bus_id
    join public.empresas e on e.id = b.empresa_id and e.estado = 'activo'
    where vi.inicio >= v_ini and vi.inicio < v_fin
  ),
  p as (
    select v.empresa_id, d.diff
    from v
    cross join lateral (
      select extract(epoch from (v.local::time - s.hora)) / 60.0 as diff
      from public.horario_salidas s
      where s.ruta_id = v.ruta_id
        and s.dia = case extract(dow from v.local)
                      when 0 then 'domingo' when 6 then 'sabado' else 'lunes_viernes' end
      order by abs(extract(epoch from (v.local::time - s.hora)))
      limit 1
    ) d
    where v.estado <> 'cancelado' and abs(d.diff) <= 30
  ),
  por_empresa as (
    select v.empresa_id,
           count(*) filter (where v.estado = 'completado') as completados,
           count(*) filter (where v.estado = 'cancelado') as cancelados,
           count(distinct v.bus_id) as buses
    from v
    group by v.empresa_id
  ),
  punt as (
    select p.empresa_id, count(*) as comparables,
           count(*) filter (where p.diff between -2 and 5) as a_tiempo
    from p
    group by p.empresa_id
  ),
  m as (
    select pe.empresa_id,
           round(pe.completados::numeric / nullif(pe.buses, 0), 1) as viajes_por_bus,
           round(100.0 * pe.cancelados / nullif(pe.completados + pe.cancelados, 0), 1) as cancelados_pct,
           -- Con menos de 5 salidas comparables el porcentaje no dice nada.
           case when coalesce(pu.comparables, 0) >= 5
                then round(100.0 * pu.a_tiempo / pu.comparables, 1) end as puntualidad_pct
    from por_empresa pe
    left join punt pu on pu.empresa_id = pe.empresa_id
  ),
  otras as (
    select * from m where empresa_id <> v_emp
  )
  select jsonb_build_object(
    'mia', (select jsonb_build_object(
        'viajes_por_bus', m.viajes_por_bus,
        'cancelados_pct', m.cancelados_pct,
        'puntualidad_pct', m.puntualidad_pct)
      from m where m.empresa_id = v_emp),
    'empresas_comparadas', (select count(*) from otras),
    'sector', case when (select count(*) from otras) >= 3 then (select jsonb_build_object(
        'viajes_por_bus', round(avg(viajes_por_bus), 1),
        'cancelados_pct', round(avg(cancelados_pct), 1),
        'puntualidad_pct', round(avg(puntualidad_pct), 1),
        'con_puntualidad', count(puntualidad_pct))
      from otras) end
  ) into r;

  return r;
end;
$$;

revoke execute on function public.comparativo_sector(date, date) from public, anon;
grant execute on function public.comparativo_sector(date, date) to authenticated;

-- Solo lo que usa el panel: sin acceso anónimo, sin borrar ni vaciar.
revoke all on public.empresa_alertas from anon;
revoke delete, truncate, references, trigger on public.empresa_alertas from authenticated;
