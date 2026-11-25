-- Pasajeros a bordo sin relleno (análisis del 25 nov 2026).
--
-- registrar_a_bordo se puede llamar sin cuenta, y la posición de cada bus es
-- pública (buses_en_vivo). Con eso, un script podía mandar la posición del bus
-- con un id de teléfono inventado por llamada y sumar hasta 90 "pasajeros"
-- cada 10 minutos por bus: el informe de la empresa mostraba gente que nunca
-- subió. Dos frenos:
--
-- 1) TOPE POR ORIGEN. Cada subida nueva guarda una huella de quién la mandó:
--    la cuenta si hay sesión, la IP si no. Es un md5 con una sal secreta y la
--    fecha de Costa Rica, así que no guarda la IP ni el usuario, y la huella de
--    hoy no se puede cruzar con la de mañana. Sin cuenta: hasta 3 subidas
--    nuevas al mismo bus cada 20 minutos (varios teléfonos pueden salir por la
--    misma IP de la operadora) y 40 por día. Con cuenta: 1 por bus cada 20
--    minutos y 30 por día.
--
-- 2) SOLO CUENTAN LAS CONFIRMADAS. La app vuelve a anotar el viaje cada 2
--    minutos mientras el pasajero sigue al lado del bus. El informe cuenta
--    solo las subidas que se confirmaron al menos una vez (visto_en 90 s o
--    más después de subio_en). Una llamada suelta ya no suma nada.

-- --------------------------------------------------------------- la sal
create table if not exists public.abordaje_sal (
  id integer primary key default 1 check (id = 1),
  sal text not null
);
alter table public.abordaje_sal enable row level security;
revoke all on public.abordaje_sal from anon, authenticated;
insert into public.abordaje_sal (id, sal)
values (1, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (id) do nothing;

-- -------------------------------------------------------------- la huella
alter table public.abordajes add column if not exists origen text;
create index if not exists abordajes_origen_idx on public.abordajes (origen, subio_en);

-- --------------------------------------------------------------- la subida
create or replace function public.registrar_a_bordo(
  p_bus_id uuid,
  p_sesion uuid,
  p_lat double precision,
  p_lng double precision
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_lat double precision;
  v_lng double precision;
  v_empresa uuid;
  v_ruta uuid;
  v_id uuid;
  v_uid uuid := auth.uid();
  v_headers json;
  v_ip text;
  v_clave text;
  v_origen text;
  -- Topes por origen: con cuenta, por persona; sin cuenta, por IP (varios
  -- teléfonos pueden salir por la misma IP de la operadora).
  v_tope_bus integer := case when auth.uid() is not null then 1 else 3 end;
  v_tope_dia integer := case when auth.uid() is not null then 30 else 40 end;
begin
  if p_bus_id is null or p_sesion is null or p_lat is null or p_lng is null then
    return false;
  end if;

  select bl.latitud, bl.longitud into v_lat, v_lng
  from public.bus_locations bl
  where bl.bus_id = p_bus_id and bl."timestamp" > now() - interval '1 minute'
  order by bl."timestamp" desc
  limit 1;
  if v_lat is null then return false; end if;

  -- Distancia aproximada en metros (equirectangular: sobra a esta escala).
  if 6371000 * sqrt(power(radians(p_lat - v_lat), 2)
       + power(radians(p_lng - v_lng) * cos(radians(p_lat)), 2)) > 200 then
    return false;
  end if;

  select b.empresa_id, b.ruta_id into v_empresa, v_ruta
  from public.buses b
  join public.empresas e on e.id = b.empresa_id and e.estado = 'activo'
  where b.id = p_bus_id;
  if v_empresa is null then return false; end if;

  -- El mismo viaje: se lo sigue viendo arriba (esto es lo que lo confirma).
  update public.abordajes a set visto_en = now()
  where a.id = (
    select x.id from public.abordajes x
    where x.bus_id = p_bus_id and x.sesion = p_sesion
      and x.visto_en > now() - interval '20 minutes'
    order by x.visto_en desc
    limit 1
  )
  returning a.id into v_id;
  if v_id is not null then return true; end if;

  -- Topes contra el relleno: más subidas en 10 minutos de las que caben en un
  -- bus no son reales, y nadie se sube a 30 buses en un día.
  if (select count(*) from public.abordajes x
      where x.bus_id = p_bus_id and x.subio_en > now() - interval '10 minutes') >= 90 then
    return false;
  end if;
  if (select count(*) from public.abordajes x
      where x.sesion = p_sesion and x.subio_en > now() - interval '1 day') >= 30 then
    return false;
  end if;

  -- Huella del origen: la cuenta, o la IP que ve Cloudflare.
  if v_uid is not null then
    v_clave := 'u:' || v_uid::text;
  else
    begin
      v_headers := current_setting('request.headers', true)::json;
    exception when others then
      v_headers := null;
    end;
    v_ip := nullif(trim(coalesce(
      v_headers ->> 'cf-connecting-ip',
      split_part(v_headers ->> 'x-forwarded-for', ',', 1)
    )), '');
    if v_ip is not null then v_clave := 'ip:' || v_ip; end if;
  end if;

  if v_clave is not null then
    v_origen := md5(
      (select s.sal from public.abordaje_sal s where s.id = 1) || '|' || v_clave || '|'
      || ((now() at time zone 'America/Costa_Rica')::date)::text
    );
    if (select count(*) from public.abordajes x
        where x.origen = v_origen and x.bus_id = p_bus_id
          and x.subio_en > now() - interval '20 minutes')
       >= v_tope_bus then
      return false;
    end if;
    if (select count(*) from public.abordajes x
        where x.origen = v_origen and x.subio_en > now() - interval '1 day')
       >= v_tope_dia then
      return false;
    end if;
  end if;

  insert into public.abordajes (bus_id, empresa_id, ruta_id, sesion, origen)
  values (p_bus_id, v_empresa, v_ruta, p_sesion, v_origen);
  return true;
end;
$$;

revoke execute on function public.registrar_a_bordo(uuid, uuid, double precision, double precision) from public;
grant execute on function public.registrar_a_bordo(uuid, uuid, double precision, double precision) to anon, authenticated;

-- ------------------------------------------------------------- el informe
-- Igual que antes, pero solo con las subidas confirmadas.
create or replace function public.pasajeros_a_bordo_empresa(p_desde date, p_hasta date)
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
  if v_emp is null or (select public.get_my_role()) <> 'admin_empresa' then
    raise exception 'Solo el administrador de la empresa ve este informe' using errcode = '42501';
  end if;
  if p_desde is null or p_hasta is null or p_hasta < p_desde or p_hasta - p_desde > 366 then
    raise exception 'Período inválido' using errcode = '22023';
  end if;
  v_ini := p_desde::timestamp at time zone 'America/Costa_Rica';
  v_fin := (p_hasta + 1)::timestamp at time zone 'America/Costa_Rica';

  with a as (
    select x.bus_id, x.ruta_id,
           extract(hour from (x.subio_en at time zone 'America/Costa_Rica'))::integer as hora,
           extract(epoch from (x.visto_en - x.subio_en)) / 60.0 as minutos
    from public.abordajes x
    where x.empresa_id = v_emp and x.subio_en >= v_ini and x.subio_en < v_fin
      and x.visto_en >= x.subio_en + interval '90 seconds'
  )
  select jsonb_build_object(
    'total', (select count(*) from a),
    'minutos_promedio', (select round(avg(a.minutos)::numeric, 0) from a where a.minutos >= 1),
    'por_hora', coalesce((
      select jsonb_agg(jsonb_build_object('hora', h.hora, 'n', h.n) order by h.hora)
      from (select a.hora, count(*) as n from a group by a.hora) h
    ), '[]'::jsonb),
    'por_ruta', coalesce((
      select jsonb_agg(jsonb_build_object('id', q.id, 'nombre', q.nombre, 'color', q.color, 'n', q.n) order by q.n desc)
      from (
        select ru.id, ru.nombre, ru.color, count(*) as n
        from a join public.rutas ru on ru.id = a.ruta_id
        group by ru.id, ru.nombre, ru.color
      ) q
    ), '[]'::jsonb),
    'por_bus', coalesce((
      select jsonb_agg(jsonb_build_object('id', q.id, 'placa', q.placa, 'unidad', q.numero_unidad, 'n', q.n) order by q.n desc)
      from (
        select b.id, b.placa, b.numero_unidad, count(*) as n
        from a join public.buses b on b.id = a.bus_id
        group by b.id, b.placa, b.numero_unidad
      ) q
    ), '[]'::jsonb)
  ) into r;
  return r;
end;
$$;

revoke execute on function public.pasajeros_a_bordo_empresa(date, date) from public, anon;
grant execute on function public.pasajeros_a_bordo_empresa(date, date) to authenticated;
