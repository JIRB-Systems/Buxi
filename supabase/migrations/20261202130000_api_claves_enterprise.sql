-- API privada para el plan Enterprise (reunión del 2 dic 2026: "integración
-- por APIs").
--
-- La empresa crea claves desde su panel y con ellas otro sistema suyo (un
-- ERP, una hoja de cálculo, su propia web) lee sus buses, viajes y rutas por
-- la función api-empresa. Lo público (rutas, horarios, buses en vivo) ya sale
-- por GTFS sin clave; esto es lo privado, por eso pide clave.
--
-- Nunca se guarda la clave: solo su sha256 y los primeros caracteres para que
-- la empresa la reconozca en la lista. Se muestra una sola vez, al crearla.
-- Solo con plan Enterprise activo o en prueba; si la empresa baja de plan, la
-- función deja de aceptar sus claves (lo revisa en cada llamada).

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.api_claves (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  nombre text not null check (char_length(nombre) between 1 and 60),
  prefijo text not null,
  hash text not null unique,
  creada_por uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  ultimo_uso timestamptz,
  revocada_at timestamptz
);

create index if not exists api_claves_empresa_idx on public.api_claves (empresa_id);

alter table public.api_claves enable row level security;

-- La empresa ve sus claves (sin el hash, ver el grant de columnas); crear y
-- revocar va por las funciones de abajo.
create policy api_claves_select on public.api_claves
  for select to authenticated
  using (empresa_id = (select public.get_my_empresa_id())
         and (select public.get_my_role()) = 'admin_empresa');

revoke all on public.api_claves from anon, authenticated;
grant select (id, empresa_id, nombre, prefijo, created_at, ultimo_uso, revocada_at) on public.api_claves to authenticated;

-- ¿Tiene la empresa el plan Enterprise vigente? La suscripción que cuenta es
-- la última creada, como en metricas_negocio.
create or replace function public.empresa_tiene_api(p_empresa uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select p.nombre = 'Enterprise' and s.estado in ('activa', 'prueba')
    from public.suscripciones s
    join public.planes p on p.id = s.plan_id
    where s.empresa_id = p_empresa
    order by s.created_at desc
    limit 1), false);
$$;

revoke execute on function public.empresa_tiene_api(uuid) from public, anon, authenticated;

create or replace function public.mi_empresa_tiene_api()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.get_my_role() = 'admin_empresa'
     and public.empresa_tiene_api(public.get_my_empresa_id());
$$;

revoke execute on function public.mi_empresa_tiene_api() from public, anon;
grant execute on function public.mi_empresa_tiene_api() to authenticated;

-- Devuelve la clave completa UNA vez. Formato: bxk_ + 40 caracteres hex.
create or replace function public.crear_clave_api(p_nombre text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_emp uuid := public.get_my_empresa_id();
  v_clave text;
  v_id uuid;
begin
  if public.get_my_role() is distinct from 'admin_empresa' or v_emp is null then
    raise exception 'Solo el administrador de la empresa puede crear claves' using errcode = '42501';
  end if;
  if not public.empresa_tiene_api(v_emp) then
    raise exception 'La API está incluida en el plan Enterprise' using errcode = '42501';
  end if;
  if coalesce(btrim(p_nombre), '') = '' then
    raise exception 'Ponele un nombre a la clave para reconocerla' using errcode = '22023';
  end if;
  if (select count(*) from public.api_claves where empresa_id = v_emp and revocada_at is null) >= 10 then
    raise exception 'Ya tenés 10 claves activas: revocá alguna antes de crear otra' using errcode = '22023';
  end if;

  v_clave := 'bxk_' || encode(extensions.gen_random_bytes(20), 'hex');
  insert into public.api_claves (empresa_id, nombre, prefijo, hash, creada_por)
  values (v_emp, left(btrim(p_nombre), 60), left(v_clave, 12),
          encode(extensions.digest(v_clave, 'sha256'), 'hex'), auth.uid())
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'clave', v_clave);
end;
$$;

revoke execute on function public.crear_clave_api(text) from public, anon;
grant execute on function public.crear_clave_api(text) to authenticated;

create or replace function public.revocar_clave_api(p_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if public.get_my_role() is distinct from 'admin_empresa' then
    raise exception 'Solo el administrador de la empresa puede revocar claves' using errcode = '42501';
  end if;
  update public.api_claves set revocada_at = now()
  where id = p_id and empresa_id = public.get_my_empresa_id() and revocada_at is null;
  if not found then
    raise exception 'Esa clave no existe o ya estaba revocada' using errcode = 'P0002';
  end if;
end;
$$;

revoke execute on function public.revocar_clave_api(uuid) from public, anon;
grant execute on function public.revocar_clave_api(uuid) to authenticated;

-- La función api-empresa corre con la clave de servicio y verifica el plan en cada llamada.
grant execute on function public.empresa_tiene_api(uuid) to service_role;
